/*
 * Sample activity diagrams (logical data only — no coordinates) and a seeded
 * random generator used by the editor and the benchmark.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ActivitySamples = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function build(def) {
    const nodes = def.nodes.map(([id, lane, label, type]) => ({ id, lane, label, type: type || 'action' }));
    const edges = def.edges.map(([from, to, label], i) => Object.assign({ id: 'E' + (i + 1), from, to }, label ? { label } : {}));
    return { name: def.name, title: def.title, lanes: def.lanes.map(([id, name]) => ({ id, name })), nodes, edges };
  }

  // Order fulfilment. The lane order in the input is deliberately poor
  // (Finance first, Customer third) so the optimiser has work to do.
  const orderFulfilment = build({
    name: 'order-fulfilment',
    title: '訂單處理 Order Fulfilment（輸入泳道順序刻意打亂）',
    lanes: [['finance', 'Finance'], ['warehouse', 'Warehouse'], ['customer', 'Customer'], ['sales', 'Sales']],
    nodes: [
      ['start', 'customer', '', 'initial'],
      ['browse', 'customer', 'Browse catalogue'],
      ['place', 'customer', 'Place order'],
      ['receive', 'sales', 'Receive order'],
      ['check', 'sales', 'In stock?', 'decision'],
      ['backorder', 'sales', 'Create back-order'],
      ['notify', 'customer', 'Receive delay notice'],
      ['confirm', 'sales', 'Confirm order'],
      ['fork', 'sales', '', 'fork'],
      ['invoice', 'finance', 'Issue invoice'],
      ['pay', 'customer', 'Pay invoice'],
      ['record', 'finance', 'Record payment'],
      ['pick', 'warehouse', 'Pick items'],
      ['pack', 'warehouse', 'Pack parcel'],
      ['ship', 'warehouse', 'Ship parcel'],
      ['join', 'sales', '', 'join'],
      ['getparcel', 'customer', 'Receive parcel'],
      ['close', 'sales', 'Close order'],
      ['end', 'sales', '', 'final'],
    ],
    edges: [
      ['start', 'browse'], ['browse', 'place'], ['place', 'receive'], ['receive', 'check'],
      ['check', 'confirm', '[yes]'], ['check', 'backorder', '[no]'], ['backorder', 'notify'],
      ['notify', 'check'], ['confirm', 'fork'], ['fork', 'invoice'], ['fork', 'pick'],
      ['invoice', 'pay'], ['pay', 'record'], ['record', 'join'], ['pick', 'pack'],
      ['pack', 'ship'], ['ship', 'getparcel'], ['ship', 'join'], ['join', 'close'],
      ['getparcel', 'close'], ['close', 'end'],
    ],
  });

  // Loan application: 4 lanes, loops (missing documents, re-evaluation)
  const loan = build({
    name: 'loan-application',
    title: '貸款申請 Loan Application（含迴圈）',
    lanes: [['manager', 'Branch Manager'], ['applicant', 'Applicant'], ['credit', 'Credit Dept.'], ['clerk', 'Bank Clerk']],
    nodes: [
      ['s', 'applicant', '', 'initial'],
      ['fill', 'applicant', '填寫申請表'],
      ['submit', 'applicant', '提交文件'],
      ['recv', 'clerk', '受理申請'],
      ['docs', 'clerk', '文件齊全?', 'decision'],
      ['ask', 'clerk', '通知補件'],
      ['supply', 'applicant', '補交文件'],
      ['enter', 'clerk', '建檔'],
      ['score', 'credit', '信用評分'],
      ['risk', 'credit', '風險等級?', 'decision'],
      ['collateral', 'credit', '評估擔保品'],
      ['review', 'manager', '主管審核'],
      ['approve', 'manager', '核准?', 'decision'],
      ['reject', 'clerk', '寄送婉拒通知'],
      ['contract', 'clerk', '準備合約'],
      ['sign', 'applicant', '簽署合約'],
      ['disburse', 'clerk', '撥款'],
      ['getmoney', 'applicant', '收到款項'],
      ['merge', 'clerk', '', 'merge'],
      ['archive', 'clerk', '歸檔'],
      ['e', 'clerk', '', 'final'],
    ],
    edges: [
      ['s', 'fill'], ['fill', 'submit'], ['submit', 'recv'], ['recv', 'docs'],
      ['docs', 'ask', '[缺件]'], ['ask', 'supply'], ['supply', 'docs'], ['docs', 'enter', '[齊全]'],
      ['enter', 'score'], ['score', 'risk'], ['risk', 'collateral', '[高]'], ['risk', 'review', '[低]'],
      ['collateral', 'review'], ['review', 'approve'], ['approve', 'reject', '[否]'],
      ['approve', 'contract', '[是]'], ['approve', 'score', '[重新評估]'], ['contract', 'sign'], ['sign', 'disburse'],
      ['disburse', 'getmoney'], ['getmoney', 'merge'], ['reject', 'merge'], ['merge', 'archive'], ['archive', 'e'],
    ],
  });

  // A minimal example
  const small = build({
    name: 'small',
    title: '簡單範例 Small',
    lanes: [['a', 'Student'], ['b', 'System']],
    nodes: [
      ['s', 'a', '', 'initial'], ['login', 'a', 'Log in'], ['auth', 'b', 'Authenticate'],
      ['ok', 'b', 'Valid?', 'decision'], ['menu', 'b', 'Show menu'], ['e', 'a', '', 'final'],
    ],
    edges: [['s', 'login'], ['login', 'auth'], ['auth', 'ok'], ['ok', 'menu', '[yes]'], ['ok', 'login', '[no]'], ['menu', 'e']],
  });

  // --------------------------------------------------- random generator --
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /**
   * Activity-like random diagram: a main flow with branches/merges, lane
   * locality (consecutive steps tend to stay in the same lane), a few loops,
   * and a shuffled lane order in the input.
   */
  function randomDiagram(o) {
    o = Object.assign({ nodes: 30, edges: 40, lanes: 4, loops: 2, seed: 1 }, o || {});
    const rnd = mulberry32(o.seed);
    const laneNames = ['Customer', 'Sales', 'Warehouse', 'Finance', 'Shipping', 'Support', 'Manager', 'IT', 'Legal', 'QA'];
    const lanes = [];
    for (let i = 0; i < o.lanes; i++) lanes.push({ id: 'L' + (i + 1), name: laneNames[i % laneNames.length] + (i >= laneNames.length ? ' ' + i : '') });
    // the "true" process order of lanes is lanes[0..]; affinity: nodes move mostly to neighbouring lanes
    const nodes = [];
    let lane = 0;
    for (let i = 0; i < o.nodes; i++) {
      if (i > 0) {
        const r = rnd();
        if (r > 0.55) lane = Math.max(0, Math.min(o.lanes - 1, lane + (rnd() < 0.5 ? -1 : 1)));
        else if (r > 0.45) lane = Math.floor(rnd() * o.lanes);
      }
      nodes.push({ id: 'N' + (i + 1), lane: lanes[lane].id, label: 'Step ' + (i + 1), type: i === 0 ? 'initial' : i === o.nodes - 1 ? 'final' : 'action' });
    }
    const edges = [];
    const key = new Set();
    const add = (a, b) => {
      const k = a + '>' + b;
      if (a === b || key.has(k)) return false;
      key.add(k);
      edges.push({ id: 'E' + (edges.length + 1), from: nodes[a].id, to: nodes[b].id });
      return true;
    };
    for (let i = 0; i + 1 < o.nodes; i++) add(i, i + 1);
    let loops = 0, guard = 0;
    while (loops < o.loops && guard++ < 1000) {
      const a = 3 + Math.floor(rnd() * (o.nodes - 5));
      const b = a - 1 - Math.floor(rnd() * 3);
      if (b > 0 && add(a, b)) loops++;
    }
    guard = 0;
    while (edges.length < o.edges && guard++ < 5000) {
      const a = 1 + Math.floor(rnd() * (o.nodes - 2));
      const b = a + 2 + Math.floor(rnd() * 4);
      if (b < o.nodes) add(a, b);
    }
    // shuffle lane order of the input (Fisher–Yates)
    const shuffled = lanes.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return {
      name: `random-${o.nodes}n-${o.edges}e-${o.lanes}l-s${o.seed}`,
      title: `隨機 ${o.nodes} 節點 / ${edges.length} 連線 / ${o.lanes} 泳道 (seed ${o.seed})`,
      lanes: shuffled, nodes, edges,
    };
  }

  const list = [orderFulfilment, loan, small];
  return {
    list,
    get(name) { return JSON.parse(JSON.stringify(list.find(s => s.name === name) || list[0])); },
    randomDiagram,
  };
}));
