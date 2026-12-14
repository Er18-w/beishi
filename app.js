/* 背识 · 交互逻辑
 * 定义题：读 → 排序(4 正确块 + 2 干扰块) → 打字/语音作答 → 宽口径采分点命中 → 计分
 * 主观题：情景 → 打字/语音作答 → 角色扮演 → 框架核对 + 采分点命中 → 计分
 * 采分点命中按同义表达宽口径匹配，判不准的由人工兜底确认。
 * 掌握度/断点存 localStorage；自动下一题可关；主动上一题即停自动。
 */
(function () {
  "use strict";

  var KEY_M = "beishi_mastery_v1";
  var KEY_L = "beishi_session_v2";   // v2：答题流程新增作答输入与采分点判定
  var KEY_A = "beishi_auto_v1";
  var KEY_O = "beishi_order_v1";     // 出题顺序：shuffle=随机打乱 / order=按题库顺序
  var KEY_P = "beishi_progress_v1";  // 每种练习各自的进度：queueKey -> {queue, idx, results, label, mode}

  var app = document.getElementById("app");

  function load(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) {} }

  var mastery = load(KEY_M, {});
  var autoDefault = load(KEY_A, true);
  var orderMode = load(KEY_O, "shuffle");
  var progress = load(KEY_P, {});
  var session = load(KEY_L, null);
  var autoTimer = null;
  var lastRoundNo = [];
  var jumpOpen = false;   // 进度跳转面板是否展开

  // 当前练习的入口参数，用于「重新开始本轮」时重建同一批题
  function idsForMode(mode) {
    mode = mode || { kind: "all" };
    if (mode.kind === "weak") return BANK.filter(function (x) { return stateOf(x.id) !== "ok"; }).map(function (x) { return x.id; });
    if (mode.kind === "type") return BANK.filter(function (x) { return x.type === mode.type; }).map(function (x) { return x.id; });
    if (mode.kind === "mod") return BANK.filter(function (x) { return x.type === mode.type && x.module === mode.mod; }).map(function (x) { return x.id; });
    if (mode.kind === "unmastered") return (lastRoundNo || []).slice();
    if (mode.kind === "single") return [mode.id];
    return BANK.map(function (x) { return x.id; });
  }
  function sameIds(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var sa = a.slice().sort().join(","), sb = b.slice().sort().join(",");
    return sa === sb;
  }
  function queueKey(ids) { return ids.slice().sort().join(",") + "|" + orderMode; }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function byId(id) { for (var i = 0; i < BANK.length; i++) if (BANK[i].id === id) return BANK[i]; return null; }
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function pctOf(id) { return mastery[id] ? mastery[id].pct : 0; }
  function stateOf(id) { var p = pctOf(id); return p >= 80 ? "ok" : p >= 40 ? "mid" : "no"; }
  function curItem() { return session ? byId(session.queue[session.idx]) : null; }
  function clearAuto() { if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; } }
  function persist() {
    save(KEY_L, session);
    if (session && session.pkey) {
      progress[session.pkey] = {
        queue: session.queue, idx: session.idx, results: session.results,
        label: session.label, mode: session.mode
      };
      save(KEY_P, progress);
    }
  }
  function record(id, pct, passed) {
    var old = mastery[id] || { tries: 0 };
    mastery[id] = { pct: pct, passed: passed, tries: old.tries + 1, last: Date.now() };
    save(KEY_M, mastery);
  }

  /* ---------- 宽口径采分点匹配 ---------- */
  // 去掉空格、标点、大小写差异；「·」「+」等连接符不参与匹配
  function norm(s) {
    return String(s == null ? "" : s).toLowerCase()
      .replace(/[\s·•.,，。、；;：:！!？?（）()《》<>“”"'‘’+\/\\\-—_]/g, "");
  }
  function matchKey(input, it, idx) {
    var text = norm(input);
    var list = [it.keys[idx]].concat(((KEY_SYNONYMS && KEY_SYNONYMS[it.id]) || [])[idx] || []);
    for (var i = 0; i < list.length; i++) {
      var v = norm(list[i]);
      if (v && text.indexOf(v) >= 0) return { hit: true, via: list[i] };
    }
    return { hit: false, via: "" };
  }
  function scoreKeys(input, it) {
    return it.keys.map(function (_, i) { return matchKey(input, it, i); });
  }
  function applyScore(input, it) {
    var res = scoreKeys(input, it);
    session.matched = res.map(function (r) { return r.via; });
    session.autoHits = res.map(function (r) { return r.hit; });
    session.confirmed = session.autoHits.slice();
  }
  function keyCheckHtml(it) {
    return it.keys.map(function (k, i) {
      var on = !!(session.confirmed && session.confirmed[i]);
      var auto = !!(session.autoHits && session.autoHits[i]);
      var mark = on ? "✓ 命中" : (auto ? "× 你取消了命中" : "点我：我答到了");
      var via = on && session.matched && session.matched[i]
        ? '<div class="kvia">匹配到：' + esc(session.matched[i]) + '</div>' : "";
      return '<div class="kcheck' + (on ? " hit" : "") + '" data-act="toggle-key" data-i="' + i + '">' +
        '<span class="kn">' + (i + 1) + '</span><span class="kt">' + esc(k) + '</span>' +
        '<span class="km">' + mark + '</span></div>' + via;
    }).join("");
  }
  function hitCount() { return (session.confirmed || []).filter(function (x) { return x; }).length; }

  function highlight(text, keys) {
    var out = esc(text);
    (keys || []).forEach(function (k) {
      var ek = esc(k);
      if (ek && out.indexOf(ek) >= 0) out = out.split(ek).join("<mark>" + ek + "</mark>");
    });
    return out;
  }

  /* ================= 首页 ================= */
  function renderHome() {
    clearAuto();
    var n = BANK.length, sum = 0, cOk = 0, cMid = 0, cNo = 0;
    BANK.forEach(function (it) {
      sum += pctOf(it.id);
      var s = stateOf(it.id);
      if (s === "ok") cOk++; else if (s === "mid") cMid++; else cNo++;
    });
    var overall = n ? Math.round(sum / n) : 0;
    var weak = BANK.filter(function (it) { return stateOf(it.id) !== "ok"; }).length;

    // 每种练习各自的进度提示（第几题 / 共几题）
    function hint(ids) {
      var p = progress[queueKey(ids)];
      return (p && p.queue && p.idx < p.queue.length) ? ' · 第 ' + (p.idx + 1) + '/' + p.queue.length + ' 题' : "";
    }
    var resumeHtml = (session && session.queue && byId(session.queue[session.idx]))
      ? '<div class="resume"><div class="resume-main" data-act="resume"><div><div class="resume-t">继续上次练习</div>' +
        '<div class="resume-s">' + esc(byId(session.queue[session.idx]).name) + ' · 第 ' + (session.idx + 1) + '/' + session.queue.length + ' 题</div></div>' +
        '<div class="resume-go">继续 ›</div></div>' +
        '<button class="resume-restart" data-act="restart-round">重新开始这一轮 ↺</button></div>' : "";

    var defMods = [], subMods = [];
    BANK.forEach(function (it) {
      var arr = it.type === "define" ? defMods : subMods;
      if (arr.indexOf(it.module) < 0) arr.push(it.module);
    });
    function chips(mods, type) {
      return mods.map(function (m) {
        var ids = BANK.filter(function (x) { return x.type === type && x.module === m; }).map(function (x) { return x.id; });
        return '<button class="chip" data-act="mode-mod" data-type="' + type + '" data-mod="' + esc(m) + '">' + esc(m) + ' ' + ids.length + hint(ids) + '</button>';
      }).join("");
    }

    var mods = [], groups = {};
    BANK.forEach(function (it) { if (!groups[it.module]) { groups[it.module] = []; mods.push(it.module); } groups[it.module].push(it); });
    var listHtml = mods.map(function (m) {
      return '<div class="mod-hd">' + esc(m) + '</div>' + groups[m].map(function (it) {
        var p = pctOf(it.id), s = stateOf(it.id);
        var barCls = s === "no" ? "no" : s === "mid" ? "mid" : "";
        return '<div class="item" data-act="single" data-id="' + it.id + '">' +
          '<div class="line"><span class="name"><i class="dot ' + s + '"></i><span class="txt">' + esc(it.name) + '</span></span>' +
          '<span class="pct">' + p + '%</span></div>' +
          '<div class="bar"><i class="' + barCls + '" style="width:' + (p < 2 ? 2 : p) + '%"></i></div></div>';
      }).join("");
    }).join("");

    app.innerHTML =
      '<div class="wrap-head"><h1>背识</h1><div class="head-sub">' + esc(COURSE) + ' · 睡前过一遍，考场上想得起</div></div>' +
      resumeHtml +
      '<div class="card"><div class="top">' +
        '<div class="ring" style="--p:' + overall + '%"><div class="in"><b>' + overall + '%</b><span>总掌握度</span></div></div>' +
        '<div class="summary"><div class="big">' + cOk + ' / ' + n + ' 条</div><div class="sub">已掌握 / 总题数</div>' +
        '<div class="row3"><span><i class="ok"></i>' + cOk + ' 掌握</span><span><i class="mid"></i>' + cMid + ' 模糊</span><span><i class="no"></i>' + cNo + ' 没过</span></div>' +
        '</div></div></div>' +
      '<div class="card"><div class="cardtitle">开始练习</div>' +
        '<div class="order-row"><span class="order-lb">出题顺序</span>' +
          '<button class="seg' + (orderMode === "shuffle" ? " on" : "") + '" data-act="set-order" data-order="shuffle">随机打乱</button>' +
          '<button class="seg' + (orderMode === "order" ? " on" : "") + '" data-act="set-order" data-order="order">按题库顺序</button></div>' +
        '<div class="modelabel">混合</div>' +
        '<button class="mode primary" data-act="mode-all"><span>混合练习 · 全部 ' + n + ' 条' + hint(BANK.map(function (x) { return x.id; })) + '</span><span class="arrow">›</span></button>' +
        '<button class="mode weak" data-act="mode-weak"><span>弱项专刷 · 未掌握 ' + weak + ' 条' + hint(BANK.filter(function (x) { return stateOf(x.id) !== "ok"; }).map(function (x) { return x.id; })) + '</span><span class="arrow">›</span></button>' +
        '<div class="modelabel">按类型</div><div class="chips">' +
          '<button class="chip" data-act="mode-type" data-type="define">只刷定义（' + BANK.filter(function (x) { return x.type === "define"; }).length + '）' + hint(BANK.filter(function (x) { return x.type === "define"; }).map(function (x) { return x.id; })) + '</button>' +
          '<button class="chip" data-act="mode-type" data-type="subject">只刷主观（' + BANK.filter(function (x) { return x.type === "subject"; }).length + '）' + hint(BANK.filter(function (x) { return x.type === "subject"; }).map(function (x) { return x.id; })) + '</button>' +
        '</div>' +
        '<div class="modelabel">定义 · 按模块</div><div class="chips">' + chips(defMods, "define") + '</div>' +
        '<div class="modelabel">主观 · 按模块</div><div class="chips">' + chips(subMods, "subject") + '</div>' +
      '</div>' +
      '<div class="card"><div class="cardtitle">知识点清单 <span class="tiny">点任意一条单独开刷</span></div>' + listHtml + '</div>' +
      '<div class="foot">内容来自「' + esc(COURSE) + '」课程 · 仅个人使用</div>';
  }

  function start(ids, label, mode, forceNew) {
    if (!ids.length) { alert("这里暂时没有题目"); return; }
    mode = mode || { kind: "all" };
    var key = queueKey(ids);
    // 内存里正是这一轮的未完成进度：直接继续，连当前小关也保留
    if (!forceNew && session && session.pkey === key && session.queue && session.idx < session.queue.length) {
      jumpOpen = false; renderDrill(); return;
    }
    // 同一批题：若已有未完成进度且非强制重开，接着上次的位置继续
    var saved = !forceNew && progress[key];
    if (saved && saved.queue && saved.idx < saved.queue.length) {
      session = {
        queue: saved.queue, idx: saved.idx, results: saved.results || [],
        label: saved.label || label, mode: saved.mode || mode,
        pkey: key, auto: autoDefault, step: 0
      };
      beginItem();
      renderDrill();
      return;
    }
    var queue = orderMode === "order" ? ids.slice() : shuffle(ids);
    session = { queue: queue, idx: 0, step: 0, label: label, mode: mode, pkey: key, auto: autoDefault, results: [] };
    beginItem(); renderDrill();
  }
  function beginItem() {
    session.step = 0;
    session.picks = []; session.pool = null; session.sortScore = 0; session.sortFeedback = "";
    session.userText = ""; session.testSubmitted = false; session.selfPass = null;
    session.matched = []; session.autoHits = []; session.confirmed = [];
    session.roleAns = null; session.roleCorrect = null;
    session.covered = []; session.frameOpen = false;
    persist();
  }

  /* ================= 刷题框架 ================= */
  var DEF_STEPS = ["读", "排序", "自测", "结果"];
  function subjNames(it) { return it.roleplay ? ["情景", "作答", "做法", "框架", "结果"] : ["情景", "作答", "框架", "结果"]; }
  function subjStep(it, name) { return subjNames(it).indexOf(name); }

  function stepDots(total, step) {
    var out = "";
    for (var i = 0; i < total; i++) out += '<i class="' + (i === step ? "on" : i < step ? "done" : "") + '"></i>';
    return out;
  }

  function renderDrill() {
    clearAuto();
    var it = curItem();
    if (!it) { finish(); return; }
    persist();
    var isDef = it.type === "define";
    var names = isDef ? DEF_STEPS : subjNames(it);
    var stepName = names[session.step] || names[0];
    var head =
      '<div class="dhead"><button class="icon-btn" data-act="exit" aria-label="退出">×</button>' +
      '<div class="dhead-mid"><div class="dhead-name">' + esc(it.name) + '</div>' +
      '<button class="dhead-meta" data-act="toggle-jump">' + (session.idx + 1) + ' / ' + session.queue.length + ' · ' + stepName + ' · 切换题目 ▾</button></div>' +
      '<button class="icon-btn" data-act="prev-item" aria-label="上一题">‹</button></div>' +
      '<div class="steps">' + stepDots(names.length, session.step) + '</div>';

    // 进度跳转面板：列出本轮全部题目，点任意一题直接切过去
    var jumpHtml = "";
    if (jumpOpen) {
      var doneMap = {};
      (session.results || []).forEach(function (r) { doneMap[r.id] = r.passed; });
      var cells = session.queue.map(function (qid, k) {
        var qit = byId(qid);
        if (!qit) return "";
        var st = doneMap[qid] === true ? "ok" : doneMap[qid] === false ? "no" : (pctOf(qid) >= 80 ? "ok" : "no");
        var cls = (k === session.idx ? " cur" : "") + (doneMap[qid] === undefined ? " unseen" : "");
        return '<button class="jcell' + cls + '" data-act="jump" data-i="' + k + '">' +
          '<span class="jn">' + (k + 1) + '</span>' +
          '<span class="jdot ' + st + '"></span>' +
          '<span class="jname">' + esc(qit.name) + '</span></button>';
      }).join("");
      jumpHtml = '<div class="jpanel"><div class="jhd">本轮 ' + session.queue.length + ' 题 · 点题切换 <button data-act="toggle-jump">收起</button></div>' +
        '<div class="jgrid">' + cells + '</div></div>';
    }

    var body = "";
    if (isDef) {
      if (stepName === "读") body = defRead(it);
      else if (stepName === "排序") body = defSort(it);
      else if (stepName === "自测") body = defTest(it);
      else body = defResult(it);
    } else {
      if (stepName === "情景") body = subjScene(it);
      else if (stepName === "作答") body = subjAnswer(it, "subject");
      else if (stepName === "做法") body = subjRole(it);
      else if (stepName === "框架") body = subjFrame(it);
      else body = subjResult(it);
    }
    app.innerHTML = head + jumpHtml + '<div class="dbody"><div class="card">' + body + '</div></div>';
    if (stepName === "结果") {
      autoTimer = setTimeout(function () { if (session && session.step === names.length - 1) goNext(); }, 2600);
    }
  }

  /* ---------- 定义题 ---------- */
  function defRead(it) {
    return '<span class="tag">第 1 关 · 读</span><div class="q">' + esc(it.q) + '</div>' +
      '<div class="body">' + highlight(it.read, it.keys) + '</div>' +
      '<div class="storybox">理解小故事：' + esc(it.story) + '</div>' +
      '<div class="smallnote">黄色 = 采分关键词。读完点「知道了」进下一关。</div>' +
      '<button class="btn" data-act="def-next">知道了 →</button>';
  }

  function defSort(it) {
    if (!session.pool) {
      var all = it.sort.correct.map(function (t, ci) { return { t: t, ci: ci }; })
        .concat(it.sort.distract.map(function (t) { return { t: t, ci: -1 }; }));
      session.pool = shuffle(all); persist();
    }
    var picksHtml = session.picks.length
      ? session.picks.map(function (pi, k) {
          return '<div class="pickrow"><span class="num">' + (k + 1) + '</span><span>' + esc(session.pool[pi].t) + '</span></div>';
        }).join("")
      : '<div class="emptypick">还没选，按正确顺序依次点下面的块</div>';
    var poolHtml = session.pool.map(function (b, pi) {
      var used = session.picks.indexOf(pi) >= 0;
      return '<button class="pool" data-act="sort-pick" data-i="' + pi + '"' + (used ? " disabled" : "") + '>' +
        '<span class="h">≡</span><span>' + esc(b.t) + '</span>' + (used ? '<span class="used">已选</span>' : "") + '</button>';
    }).join("");
    return '<span class="tag">第 2 关 · 排序</span>' +
      '<div class="q">把「' + esc(it.name) + '」按正确顺序排好</div>' +
      '<div class="hint">从 6 块里挑出正确的 4 块，按 提出者 → 起源/定义 → 核心 → 启示 依次点选。</div>' +
      '<div class="picks">' + picksHtml + '</div><div class="poolwrap">' + poolHtml + '</div>' +
      '<div class="row2"><button class="btn2" data-act="sort-undo"' + (session.picks.length ? "" : " disabled") + '>撤销上一个</button>' +
      '<button class="btn" data-act="sort-submit"' + (session.picks.length === 4 ? "" : " disabled") + '>提交排序 →</button></div>';
  }

  function defTest(it) {
    var head = '<span class="tag">第 3 关 · 自测</span><div class="q">' + esc(it.q) + '</div>' +
      (session.sortFeedback ? '<div class="hint">上一关排序：' + esc(session.sortFeedback) + '</div>' : "");
    if (!session.testSubmitted) {
      return head + '<div class="hint">把答案打出来或按住话筒说出来，系统会按采分点给你命中提示。</div>' +
        '<textarea id="answerBox" class="answer" placeholder="在这里说一遍答案（支持语音输入）">' + esc(session.userText) + '</textarea>' +
        '<button class="btn" data-act="test-submit">提交并对照 →</button>';
    }
    var hc = hitCount();
    return head +
      '<div class="yourtext">' + esc(session.userText || "（没写字）") + '</div>' +
      '<div class="reveal">' + highlight(it.read, it.keys) + '</div>' +
      '<div class="keylabel">采分点命中（' + hc + '/' + it.keys.length + '）· 判不准的点一下可改</div>' +
      keyCheckHtml(it) +
      '<div class="ask">按上面的命中情况，这题算过了吗？</div>' +
      '<div class="row2"><button class="btn2" data-act="test-fail">没过，再练</button>' +
      '<button class="btn" data-act="test-pass">过了 ✓</button></div>';
  }

  function resultView(it, pct, passed, lines) {
    return '<span class="tag">本条结果</span>' +
      '<div class="verdict ' + (passed ? "v-ok" : "v-no") + '">' + (passed ? "已掌握" : "未掌握") + ' · ' + pct + '%</div>' +
      '<div class="resultlines">' + lines.map(function (l) { return '<div>' + esc(l) + '</div>'; }).join("") + '</div>' +
      '<div class="keylabel">采分点</div><div class="keys">' +
        it.keys.map(function (k) { return '<span class="key">' + esc(k) + '</span>'; }).join("") + '</div>' +
      '<div class="row2"><button class="btn2" data-act="retry">再练这条</button>' +
      '<button class="btn" data-act="next">' + (session.idx === session.queue.length - 1 ? "完成本轮 →" : "下一题 →") + '</button></div>' +
      '<button class="autotoggle" data-act="toggle-auto">自动下一题：' + (session.auto ? "开" : "关") + '（点击切换）</button>' +
      '<button class="textbtn" data-act="prev-item">‹ 上一题（停止自动）</button>';
  }
  function defResult(it) {
    var pct = pctOf(it.id), passed = !!(mastery[it.id] && mastery[it.id].passed);
    return resultView(it, pct, passed, [
      "排序 " + session.sortScore + " / 60",
      "采分点 " + hitCount() + " / " + it.keys.length + " → 自测 " + (session.selfPass ? "过了" : "没过")
    ]);
  }

  /* ---------- 主观题 ---------- */
  function subjScene(it) {
    var primerHtml = "";
    if (it.primer) {
      var p = it.primer;
      var rows = (p.rows || []).map(function (r) {
        return '<div class="prow"><span class="rl">' + esc(r[0]) + '</span><span class="rr">' + esc(r[1]) + '</span></div>';
      }).join("");
      primerHtml = '<div class="primer">' +
        '<div class="ptitle">' + esc(p.title) + '</div>' +
        '<div class="pintro">' + esc(p.intro) + '</div>' +
        '<div class="prows">' + rows + '</div>' +
        '<div class="pnote">' + esc(p.note) + '</div>' +
        '</div><div class="primer-gap"></div>';
    }
    return primerHtml +
      '<span class="tag">情景题目</span><div class="q">' + esc(it.scene) + '</div>' +
      '<div class="body">先想清楚：属于哪种准备度？该用哪种领导风格？具体怎么带？</div>' +
      '<button class="btn" data-act="subj-next">我答完了 →</button>';
  }

  function subjAnswer(it) {
    return '<span class="tag">作答 · 打字或语音</span><div class="q">把你的思路说出来</div>' +
      '<div class="hint">说出准备度、领导风格和具体做法。系统按采分点给命中提示，判不准的你可自己改。</div>' +
      '<textarea id="answerBox" class="answer" placeholder="在这里作答（支持语音输入）">' + esc(session.userText) + '</textarea>' +
      '<button class="btn" data-act="answer-submit">提交作答 →</button>';
  }

  function subjRole(it) {
    var rp = it.roleplay;
    var opts = rp.options.map(function (o, i) {
      return '<button class="opt' + (session.roleAns === i ? " sel" : "") + '" data-act="role-pick" data-i="' + i + '">' +
        '<span class="L">' + "ABCD"[i] + '</span><span>' + esc(o) + '</span></button>';
    }).join("");
    var fb = session.roleAns == null ? "" :
      '<div class="fb ' + (session.roleCorrect ? "right" : "wrong") + '">' +
      (session.roleCorrect ? "选对了 ✓" : "再想想：正解是 " + "ABCD"[rp.answer] + "。") + '</div>';
    return '<span class="tag">角色扮演 · 选做法</span><div class="q">' + esc(rp.q) + '</div>' +
      '<div class="opts">' + opts + '</div>' + fb +
      (session.roleAns == null
        ? '<button class="btn" data-act="role-submit" disabled>确认选择 →</button>'
        : '<button class="btn" data-act="role-next">' + (session.roleCorrect ? "继续核对框架 →" : "看看框架，继续 →") + '</button>');
  }

  function subjFrame(it) {
    var total = it.keys.length;
    var need = Math.ceil(total * 0.8);
    var rb = it.roleplay
      ? '<div class="hint">角色扮演：你选 ' + "ABCD"[session.roleAns] + '，正解 ' + "ABCD"[it.roleplay.answer] + (session.roleCorrect ? "（正确）" : "（不符）") + '</div>' : "";
    if (!session.frameOpen) {
      var skel = it.framework.map(function (f, i) {
        return '<div class="frame"><b>第 ' + (i + 1) + ' 点</b>' + esc(f.title) + '</div>';
      }).join("");
      return '<span class="tag">论述完 · 框架核对</span><div class="q">先亮骨架，对照自己结构对不对</div>' + rb + skel +
        '<button class="btn2" data-act="frame-open">展开采分点命中 + 每点细节</button>' +
        '<div class="smallnote">命中 ≥80%（本题 ' + need + '/' + total + ' 点）算过；判不准的可手动改。</div>';
    }
    var cards = it.framework.map(function (f, i) {
      var cov = session.covered.indexOf(i) >= 0;
      return '<div class="fcard' + (cov ? " covered" : "") + '" data-act="toggle-cover" data-i="' + i + '">' +
        '<div class="fhead"><span class="n">' + (i + 1) + '</span><span>' + esc(f.title) + '</span>' +
        '<span class="mk">' + (cov ? "✓ 答到了" : "点我：答到了") + '</span></div>' +
        '<div class="fdetail">' + esc(f.detail) + '</div></div>';
    }).join("");
    var hc = hitCount();
    return '<span class="tag">论述完 · 框架核对</span><div class="q">对照采分点与框架细节</div>' + rb +
      '<div class="yourtext">' + esc(session.userText || "（没写字）") + '</div>' +
      '<div class="keylabel">采分点自动命中（' + hc + '/' + total + '）· 判不准的点一下可改</div>' +
      keyCheckHtml(it) +
      '<div class="hit">当前命中 ' + hc + '/' + total + '（' + Math.round(hc / total * 100) + '%）· 需 ≥80%（' + need + '/' + total + ' 点）</div>' +
      '<div class="modelabel">框架细节（结构参考，不单独计分）</div>' + cards +
      '<button class="btn" data-act="frame-submit">提交判定 →</button>';
  }

  function subjResult(it) {
    var pct = pctOf(it.id), passed = !!(mastery[it.id] && mastery[it.id].passed);
    var lines = [];
    if (it.roleplay) lines.push("角色扮演：" + (session.roleCorrect ? "选对 " + "ABCD"[session.roleAns] : "选错（正解 " + "ABCD"[it.roleplay.answer] + "）"));
    lines.push("采分点命中 " + hitCount() + "/" + it.keys.length + "（" + Math.round(hitCount() / it.keys.length * 100) + "%）");
    return resultView(it, pct, passed, lines);
  }

  /* ================= 导航 ================= */
  function goNext() {
    if (session.idx >= session.queue.length - 1) { finish(); return; }
    session.idx++; beginItem(); renderDrill();
  }
  function stopAuto() { session.auto = false; autoDefault = false; save(KEY_A, false); clearAuto(); }
  function finish() {
    var ok = session.results.filter(function (r) { return r.passed; }).map(function (r) { return byId(r.id); });
    var no = session.results.filter(function (r) { return !r.passed; }).map(function (r) { return byId(r.id); });
    lastRoundNo = no.map(function (x) { return x.id; });
    function rows(arr) {
      return arr.length ? arr.map(function (it) {
        return '<div class="sum-row"><span>' + esc(it.name) + '</span><span class="state ' + (stateOf(it.id) === "ok" ? "ok" : "no") + '">' + pctOf(it.id) + '%</span></div>';
      }).join("") : '<div class="smallnote">（无）</div>';
    }
    clearAuto();
    if (session && session.pkey) { delete progress[session.pkey]; save(KEY_P, progress); }
    drop(KEY_L); session = null;
    app.innerHTML =
      '<div class="wrap-head"><h1>本轮完成</h1><div class="head-sub">共 ' + (ok.length + no.length) + ' 条 · 已掌握 ' + ok.length + ' 条</div></div>' +
      '<div class="card"><div class="cardtitle">已掌握</div>' + rows(ok) + '</div>' +
      '<div class="card"><div class="cardtitle">未掌握</div>' + rows(no) + '</div>' +
      (no.length ? '<button class="btn" data-act="drill-unmastered">只刷未掌握 · ' + no.length + ' 条 →</button>' : "") +
      '<button class="btn2" data-act="go-home">返回首页</button>';
  }
  function boxValue() { var box = document.getElementById("answerBox"); return box ? box.value : ""; }

  /* ================= 事件 ================= */
  app.addEventListener("click", function (e) {
    var el = e.target.closest("[data-act]");
    if (!el) return;
    var act = el.getAttribute("data-act");
    var i = parseInt(el.getAttribute("data-i") || "0", 10);
    var it = curItem();

    // 首页
    if (act === "resume") { if (session) { jumpOpen = false; renderDrill(); } return; }
    if (act === "restart-round") {
      if (session) { var key = session.pkey, mode = session.mode, label = session.label; delete progress[key]; save(KEY_P, progress); start(idsForMode(mode), label, mode, true); }
      return;
    }
    if (act === "set-order") {
      orderMode = el.getAttribute("data-order"); save(KEY_O, orderMode); renderHome(); return;
    }
    if (act === "mode-all") { start(idsForMode({ kind: "all" }), "混合练习", { kind: "all" }); return; }
    if (act === "mode-weak") { start(idsForMode({ kind: "weak" }), "弱项专刷", { kind: "weak" }); return; }
    if (act === "mode-type") {
      var t = el.getAttribute("data-type");
      start(idsForMode({ kind: "type", type: t }), t === "define" ? "只刷定义" : "只刷主观", { kind: "type", type: t }); return;
    }
    if (act === "mode-mod") {
      var ty = el.getAttribute("data-type"), md = el.getAttribute("data-mod");
      start(idsForMode({ kind: "mod", type: ty, mod: md }), md, { kind: "mod", type: ty, mod: md }); return;
    }
    if (act === "single") { var id = el.getAttribute("data-id"); start([id], byId(id).name, { kind: "single", id: id }); return; }
    if (act === "drill-unmastered") { start(lastRoundNo.slice(), "只刷未掌握", { kind: "unmastered" }); return; }
    if (act === "go-home") { renderHome(); return; }

    // 刷题通用
    if (act === "exit") { jumpOpen = false; if (session) persist(); renderHome(); return; }
    if (act === "prev-item") {
      stopAuto(); jumpOpen = false;
      if (session.idx > 0) { session.idx--; beginItem(); renderDrill(); }
      else { persist(); renderHome(); }
      return;
    }
    if (act === "retry") { jumpOpen = false; beginItem(); renderDrill(); return; }
    if (act === "next") { jumpOpen = false; goNext(); return; }
    if (act === "toggle-jump") { jumpOpen = !jumpOpen; renderDrill(); return; }
    if (act === "jump") {
      stopAuto(); jumpOpen = false; session.idx = i; beginItem(); renderDrill(); return;
    }
    if (act === "toggle-auto") {
      session.auto = !session.auto; autoDefault = session.auto; save(KEY_A, session.auto);
      renderDrill(); return;
    }
    if (act === "toggle-key") {
      session.confirmed[i] = !session.confirmed[i]; persist(); renderDrill(); return;
    }

    // 定义题
    if (act === "def-next") { session.step = 1; persist(); renderDrill(); return; }
    if (act === "sort-pick") {
      if (session.picks.indexOf(i) < 0) { session.picks.push(i); persist(); renderDrill(); }
      return;
    }
    if (act === "sort-undo") { session.picks.pop(); persist(); renderDrill(); return; }
    if (act === "sort-submit") {
      var hit = 0;
      session.picks.forEach(function (pi, k) { if (session.pool[pi].ci === k) hit++; });
      session.sortScore = Math.round(hit / 4 * 60);
      session.sortFeedback = "命中 " + hit + "/4 块 → " + session.sortScore + "/60";
      session.step = 2; persist(); renderDrill(); return;
    }
    if (act === "test-submit") {
      session.userText = boxValue(); applyScore(session.userText, it); session.testSubmitted = true;
      persist(); renderDrill(); return;
    }
    if (act === "test-pass" || act === "test-fail") {
      var pass = act === "test-pass";
      session.selfPass = pass;
      var selfScore = pass ? Math.round(hitCount() / it.keys.length * 40) : 0;
      var pct = session.sortScore + selfScore;
      record(it.id, pct, pct >= 80);
      session.results.push({ id: it.id, pct: pct, passed: pct >= 80 });
      session.step = 3; persist(); renderDrill(); return;
    }

    // 主观题
    if (act === "subj-next") { session.step = subjStep(it, "作答"); persist(); renderDrill(); return; }
    if (act === "answer-submit") {
      session.userText = boxValue(); applyScore(session.userText, it);
      session.step = subjStep(it, it.roleplay ? "做法" : "框架");
      session.frameOpen = false;
      persist(); renderDrill(); return;
    }
    if (act === "role-pick") { session.roleAns = i; session.roleCorrect = (i === it.roleplay.answer); persist(); renderDrill(); return; }
    if (act === "role-next") { session.step = subjStep(it, "框架"); session.frameOpen = false; persist(); renderDrill(); return; }
    if (act === "frame-open") { session.frameOpen = true; persist(); renderDrill(); return; }
    if (act === "toggle-cover") {
      var at = session.covered.indexOf(i);
      if (at >= 0) session.covered.splice(at, 1); else session.covered.push(i);
      persist(); renderDrill(); return;
    }
    if (act === "frame-submit") {
      var hc = hitCount();
      var rate = hc / it.keys.length;
      var p = Math.round(rate * 100);
      var okPass = rate >= 0.8 && (!it.roleplay || session.roleCorrect);
      record(it.id, p, okPass);
      session.results.push({ id: it.id, pct: p, passed: okPass });
      session.step = subjStep(it, "结果"); persist(); renderDrill(); return;
    }
  });

  window.addEventListener("beforeunload", function () { if (session) persist(); });

  renderHome();
})();
