// Khung thay cho phần "dash" của trang claude.ai: trang cũ (khung.html) chạy nguyên văn, chỉ khác là số
// không gọi Wiko hay Drive lúc mở mà đọc từ file lấy sẵn (du_lieu/wiko.json, du_lieu/drive/*).
// Mỗi lần dựng trang đổi mã bản (window.__BAN__) để trình duyệt không giữ file số của lượt cũ (lỗi thấy 28/11/2026).
const BAN = '?v=' + encodeURIComponent(window.__BAN__ || '');
(function () {
  'use strict';
  const NGUON = window.__NGUON__ || {};           // id -> {title, source}
  const params = Object.assign({}, window.__PARAMS__ || {});
  const loaders = {}, calcs = {}, draws = {}, onDatas = [];
  const state = {};                                 // id -> {status, data, columns, meta, message, key, refreshing}
  const calcMemo = {};
  let ver = 0;                                      // tăng mỗi khi có số mới hay đổi tham số

  // ---------- số lấy sẵn ----------
  let WIKO = null, DRIVE = null;
  const san = Promise.all([
    fetch('du_lieu/wiko.json' + BAN).then((r) => { if (!r.ok) throw new Error('Không đọc được du_lieu/wiko.json'); return r.json(); }),
    fetch('du_lieu/drive.json' + BAN).then((r) => { if (!r.ok) throw new Error('Không đọc được du_lieu/drive.json'); return r.json(); }),
  ]).then(([w, d]) => { WIKO = w; DRIVE = d; });
  const fileCache = {};

  const fill = (v) => {
    if (typeof v === 'string') {
      const m = v.match(/^\{\{(\w+)\}\}$/);
      if (m) return params[m[1]];
      return v.replace(/\{\{(\w+)\}\}/g, (_, k) => (params[k] == null ? '' : String(params[k])));
    }
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = fill(v[k]); return o; }
    return v;
  };

  // Wiko: trả các dòng đã lấy sẵn của đúng dataset, lọc theo brand đang chọn. Không bao giờ bị cắt.
  const wikoAnswer = (id, args) => {
    const src = id === 'closed_fill' || id === 'closed_log' ? null : WIKO.datasets[id];
    if (id === 'pic_skus') return { error: 'owner_unavailable', message: 'Bản lưu sẵn không tra người trên Wiko; chọn PIC từ file PIC PPC.' };
    if (!src) return { rows: [], truncated: false, rows_total: 0, refreshed_at: WIKO.lay_luc };
    const bf = args && args.filters && args.filters.brand_code;
    const bl = Array.isArray(bf) ? bf : bf ? [bf] : null;
    const rows = bl && bl.length ? src.rows.filter((r) => !('brand_code' in r) || bl.includes(r.brand_code)) : src.rows;
    return { rows, truncated: false, rows_total: rows.length, refreshed_at: src.refreshed_at || WIKO.lay_luc, data_until_pt: src.data_until_pt ?? null, label: src.label ?? null, by: src.by || [], units: src.units || {} };
  };

  // Drive: giả lời của search_files / read_file_content từ danh sách file đã chép.
  const driveSearch = (args) => {
    const q = String(args.query || '');
    const parent = (q.match(/parentId = '([^']+)'/) || [])[1];
    const eq = [...q.matchAll(/title = '([^']+)'/g)].map((m) => m[1]);
    const has = [...q.matchAll(/title contains '([^']+)'/g)].map((m) => m[1]);
    const files = (DRIVE.folders[parent] || []).filter((f) => eq.includes(f.name) || has.some((h) => f.name.includes(h)));
    return { files: files.map((f) => ({ id: f.path, title: f.name, modifiedTime: f.modified, trashed: false })) };
  };
  const driveRead = async (args) => {
    const p = args.fileId;
    if (!fileCache[p]) fileCache[p] = fetch('du_lieu/drive/' + p.split('/').map(encodeURIComponent).join('/') + BAN).then((r) => { if (!r.ok) throw new Error('Không đọc được file ' + p); return r.text(); });
    return { fileContent: await fileCache[p] };
  };

  // Bán thật so plan từng ngày (04/12/2026): file riêng du_lieu/ppc_sku.json {den, sku: {SKU: [[ngày, bán, plan, brand]]}},
  // chỉ tải khi chọn một SKU lần đầu; lọc theo SKU đang chọn và brand đang chọn.
  let ppcFile = null;
  const ppcSkuAnswer = async (args) => {
    const f = args && args.filters ? args.filters : {};
    const bl = Array.isArray(f.brand_code) ? f.brand_code : f.brand_code ? [f.brand_code] : null;
    if (!f.sku) return { rows: [], truncated: false, rows_total: 0 };
    if (!ppcFile) ppcFile = fetch('du_lieu/ppc_sku.json' + BAN).then((r) => { if (!r.ok) throw new Error('Lượt cập nhật hôm nay chưa lấy được số bán từng ngày.'); return r.json(); });
    let j;
    try { j = await ppcFile; } catch (err) { ppcFile = null; throw err; }
    const rows = (j.sku[f.sku] || []).filter((r) => !bl || !bl.length || bl.includes(r[3])).map((r) => ({ date_pt: r[0], actual_units: r[1], plan_units: r[2] }));
    return { rows, truncated: false, rows_total: rows.length, data_until_pt: j.den ?? null, label: (j.tu || '') + '..' + (j.den || '') };
  };

  // 14/12/2026: bán thật từng ngày của SKU chưa có plan, khoá "ban" trong cùng file ppc_sku.json {SKU: [[ngày, bán, brand]]}.
  const banSkuAnswer = async (args) => {
    const f = args && args.filters ? args.filters : {};
    const bl = Array.isArray(f.brand_code) ? f.brand_code : f.brand_code ? [f.brand_code] : null;
    if (!f.sku) return { rows: [], truncated: false, rows_total: 0 };
    if (!ppcFile) ppcFile = fetch('du_lieu/ppc_sku.json' + BAN).then((r) => { if (!r.ok) throw new Error('Lượt cập nhật hôm nay chưa lấy được số bán từng ngày.'); return r.json(); });
    let j;
    try { j = await ppcFile; } catch (err) { ppcFile = null; throw err; }
    const rows = ((j.ban || {})[f.sku] || []).filter((r) => !bl || !bl.length || bl.includes(r[2])).map((r) => ({ date_pt: r[0], units: r[1] }));
    return { rows, truncated: false, rows_total: rows.length, data_until_pt: j.den ?? null, label: (j.tu || '') + '..' + (j.den || '') };
  };

  const callTool = async (id, tool, args) => {
    await san;
    if (tool === 'mart_query' && id === 'ppc_sku') return ppcSkuAnswer(args);
    if (tool === 'mart_query' && id === 'ban_sku') return banSkuAnswer(args);
    if (tool === 'mart_query') return wikoAnswer(id, args);
    if (tool === 'search_files') return driveSearch(args);
    if (tool === 'read_file_content') return driveRead(args);
    throw new Error('Bản lưu sẵn không có lời gọi ' + tool);
  };

  const normal = (out) => {
    if (Array.isArray(out)) return { data: out, columns: out[0] ? Object.keys(out[0]) : [], meta: [], truncated: false };
    if (out && Array.isArray(out.rows) && !out.data) return { data: out.rows, columns: out.columns || (out.rows[0] ? Object.keys(out.rows[0]) : []), meta: out.meta || [], truncated: !!out.truncated };
    if (out && 'data' in out) return { data: out.data, columns: out.columns || (Array.isArray(out.data) && out.data[0] ? Object.keys(out.data[0]) : []), meta: out.meta || [], truncated: !!out.truncated };
    return { data: out, columns: [], meta: [], truncated: false };
  };

  const load = (id, key, args) => {
    const src = NGUON[id].source;
    const st = state[id];
    st.dangTai = (st.dangTai || 0) + 1;
    (async () => {
      const answer = await callTool(id, src.tool, args);
      const L = loaders[id];
      let out;
      if (L) out = await L.fn({ answer, args, items: [answer], call: (t, a) => callTool(id, t, a), read: {} });
      else {
        if (answer && answer.error) throw new Error(answer.message || answer.error);
        out = answer && answer.rows ? answer.rows : answer;
      }
      return normal(out);
    })().then((r) => {
      if (st.key !== key) return;
      Object.assign(st, r, { status: 'ok', refreshing: false, message: '' });
      ver++; schedule();
    }, (err) => {
      if (st.key !== key) return;
      Object.assign(st, { status: 'error', data: [], columns: [], meta: [], refreshing: false, message: String((err && err.message) || err) });
      ver++; schedule();
    });
  };

  const dataOf = (id) => {
    if (calcs[id]) return calcData(id);
    if (!NGUON[id]) return { status: 'missing', data: [], columns: [], meta: [], message: 'Không có nguồn ' + id };
    const args = fill(NGUON[id].source.args || {});
    const key = JSON.stringify(args);
    let st = state[id];
    if (!st) { st = state[id] = { status: 'loading', data: [], columns: [], meta: [], message: '', key, refreshing: false }; load(id, key, args); }
    else if (st.key !== key) { st.key = key; if (st.status === 'ok') st.refreshing = true; else st.status = 'loading'; load(id, key, args); }
    return { status: st.status, data: st.data, columns: st.columns, meta: st.meta, message: st.message, refreshing: st.refreshing, truncated: !!st.truncated };
  };

  const calcData = (id) => {
    const c = calcs[id];
    const ins = c.inputs.map((x) => dataOf(x));
    const bad = ins.find((x) => x.status === 'error');
    if (bad) return { status: 'error', data: null, columns: [], meta: [], message: bad.message, refreshing: false, truncated: false };
    if (ins.some((x) => x.status !== 'ok')) return { status: 'loading', data: null, columns: [], meta: [], message: '', refreshing: false, truncated: false };
    const m = calcMemo[id];
    if (m && m.ver === ver) return m.out;
    let out;
    const t0 = performance.now();
    try {
      const v = c.fn(...ins.map((x) => x.data));
      ghiTG('tinh:' + id, t0);
      out = { status: 'ok', data: v, columns: Array.isArray(v) && v[0] && typeof v[0] === 'object' ? Object.keys(v[0]) : [], meta: [], message: '', refreshing: ins.some((x) => x.refreshing), truncated: false };
    } catch (err) {
      console.error('calc ' + id, err);
      out = { status: 'error', data: null, columns: [], meta: [], message: String((err && err.message) || err), refreshing: false, truncated: false };
    }
    calcMemo[id] = { ver, out };
    return out;
  };

  // ---------- vẽ ----------
  let pending = false, running = false;
  const schedule = () => { if (pending) return; pending = true; setTimeout(render, 0); };
  const made = new WeakMap();
  const doTG = (window.__doTG = {});
  const ghiTG = (k, t0) => { doTG[k] = (doTG[k] || 0) + (performance.now() - t0); };
  const runDraw = (name, el) => {
    const d = draws[name];
    if (!d) return;
    const t0 = performance.now();
    try {
      if (typeof d === 'function') d(el);
      else {
        if (!made.has(el)) { el.replaceChildren(); made.set(el, d.mount ? d.mount(el) : undefined); }
        if (d.update) d.update(el, made.get(el));
      }
    } catch (err) { console.error('draw ' + name, err); }
    ghiTG('ve:' + name, t0);
  };
  const visible = (el) => !el.closest('[hidden]');
  function render() {
    pending = false;
    if (running) { schedule(); return; }
    running = true;
    const t0 = performance.now();
    doTG._soLanVe = (doTG._soLanVe || 0) + 1;
    try {
      for (const f of onDatas) { try { f(); } catch (err) { console.error('onData', err); } }
      for (const name of Object.keys(draws)) for (const el of document.querySelectorAll('[data-draw="' + name + '"]')) if (visible(el)) runDraw(name, el);
    } finally { running = false; ghiTG('_tongVe', t0); }
  }

  const dash = {
    data: dataOf,
    loader: (id, def) => { loaders[id] = def; },
    calc: (id, def) => { calcs[id] = def; },
    draw: (name, fn) => {
      if (fn === undefined) { for (const el of document.querySelectorAll('[data-draw="' + name + '"]')) if (visible(el)) runDraw(name, el); return; }
      draws[name] = fn;
    },
    onData: (fn) => { onDatas.push(fn); try { fn(); } catch (err) { console.error('onData', err); } },
    params: () => params,
    setParams: (p) => {
      let ch = false;
      for (const k of Object.keys(p)) if (JSON.stringify(params[k]) !== JSON.stringify(p[k])) { params[k] = p[k]; ch = true; }
      if (ch) { ver++; schedule(); }
    },
    resetParams: () => { for (const k of Object.keys(params)) delete params[k]; Object.assign(params, window.__PARAMS__ || {}); ver++; schedule(); },
    refresh: () => {},
    // 01/12/2026: trang gọi setLink mỗi khi đổi tab; khung chỉ vẽ phần đang hiện nên phải vẽ phần của tab vừa mở
    // (trước đó tab Đợt order mở ra trống vì bảng chưa từng được vẽ).
    setLink: (name) => {
      try { history.replaceState(null, '', '#' + name); } catch (err) { /* bỏ qua */ }
      for (const el of document.querySelectorAll('[data-page="' + name + '"] [data-draw]')) if (visible(el)) runDraw(el.dataset.draw, el);
    },
    colors: ['#3FABAF', '#FD5825', '#222222', '#8C6BB1', '#E0A800', '#6B8E23'],
    schedule,
    _veNgay: render,   // chỉ để đo thời gian vẽ khi kiểm
    _trangThai: state, // chỉ để kiểm
  };
  window.dash = dash;
  window.addEventListener('resize', schedule);
  san.then(schedule, (err) => { const b = document.getElementById('ban-tin-loi'); if (b) { b.hidden = false; b.textContent = String(err.message || err); } });
})();
