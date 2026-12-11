/* United World Earth — membership, wallet and the United World Earth Coin.
   One shared file for every page: the header member chip, the homepage logo
   entrance + join ask, the Join page's join / sign-in / member area, the
   mining desk, wallet-to-wallet sends with the photographic seal, and the
   public issuance counter on the Currency page.

   Privacy, in plain terms:
   - Passwords are handled ONLY by Supabase Auth. This file passes them to the
     sign-in service and never stores, logs or sends them anywhere else.
   - Presence (the mining) is measured on this device, only while a member is
     signed in and the tab is visible. Nothing about presence is tracked for
     signed-out visitors.
   - The photographic seal: a send is sealed with a live photo taken on the
     member's own device. The photo NEVER leaves the device — only its
     SHA-256 fingerprint is written into the ledger.
   - The member roll (uwe_members) is insert-only from this site: the site can
     add a member, it can never read the list back. */
(function () {
  "use strict";

  var SB_URL = "https://ybfqhbbpntfsvzkixrmd.supabase.co";
  var SB_KEY = "sb_publishable_eql-gimqJiKlIG7jFeb5ew_uw_QuQa1"; /* publishable key — the same one the fleet's pages carry */
  var CONSENT_VERSION = "uwe-1.0";

  /* === THE COIN ===
     UWE_COINS_PER_HOUR is the one rate constant (Trevor's standing law:
     100 coins per hour of presence). Block math derives from it:
     1 block = 6 minutes of presence = 10 coins; 10 blocks = 1 hour = 100. */
  var UWE_COINS_PER_HOUR = 100;
  var UWE_BLOCK_MINUTES = 6;
  var UWE_COINS_PER_BLOCK = UWE_COINS_PER_HOUR * UWE_BLOCK_MINUTES / 60; /* 10 */
  var UWE_BLOCK_MS = UWE_BLOCK_MINUTES * 60 * 1000;
  var GENESIS = "UWE-GENESIS";
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtNum(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function normEmail(v) { return String(v || "").trim().toLowerCase(); }
  function sGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }
  function fmtClock(ms) {
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return (h > 0 ? h + ":" + p(m) : m) + ":" + p(ss) + (h > 0 ? "" : "");
  }

  /* ---------- SHA-256 + the hash chain ---------- */
  function sha256Hex(text) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
    });
  }
  function sha256Buf(buf) {
    return crypto.subtle.digest("SHA-256", buf).then(function (out) {
      return Array.prototype.map.call(new Uint8Array(out), function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
    });
  }
  /* The canonical string every entry hash is computed over. Must match the
     SQL in uwe-members.sql character for character. */
  function canonical(e) {
    return ["UWE1", e.user_id, e.seq, e.kind, e.amount, e.balance_after,
      e.transfer_id || "", e.counterparty || "", e.seal_hash || "", e.prev_hash].join("|");
  }

  /* ---------- state ---------- */
  var sb = null;
  var session = null;
  var walletReady = false;       /* wallet + ledger answered */
  var walletMissing = false;     /* the member-database SQL has not run yet */
  var balance = 0;
  var headHash = GENESIS;
  var headSeq = 0;
  var sealing = false;
  var presentMs = parseInt(sGet("uwePresentMs") || "0", 10) || 0;
  var sealedMs = parseInt(sGet("uweSealedMs") || "0", 10) || 0;
  var blocksSession = parseInt(sGet("uweBlocksSession") || "0", 10) || 0;
  var earnedSession = parseInt(sGet("uweEarnedSession") || "0", 10) || 0;
  var lastTick = null;

  function client() {
    if (sb) { return sb; }
    if (!window.supabase || !window.supabase.createClient) { return null; }
    try {
      sb = window.supabase.createClient(SB_URL, SB_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    } catch (e) { sb = null; }
    return sb;
  }
  function dbMissing(err) {
    if (!err) { return false; }
    var m = String(err.message || "") + " " + String(err.code || "");
    return /uwe_|PGRST202|PGRST205|does not exist|schema cache/i.test(m);
  }

  /* ---------- header member chip (every page) ---------- */
  function renderChip() {
    var chip = $("member-chip");
    if (!chip) { return; }
    if (session && session.user) {
      var bal = walletMissing ? "" :
        '<span class="chip-coins">' + fmtNum(balance) + " United World Earth Coins</span>";
      chip.innerHTML = bal +
        "<span>Signed in as " + esc(session.user.email) + "</span>" +
        '<a href="join.html">My wallet</a>' +
        '<button type="button" class="chip-btn" id="chip-signout">Sign out</button>';
      var b = $("chip-signout");
      if (b) { b.addEventListener("click", signOut); }
    } else {
      chip.innerHTML = '<span>Members earn United World Earth Coins by presence.</span>' +
        '<a href="join.html">Join</a><a href="join.html">Sign in</a>';
    }
  }

  /* ---------- balance displays (any page) ---------- */
  function renderBalances() {
    var els = document.querySelectorAll(".js-balance");
    for (var i = 0; i < els.length; i++) {
      els[i].textContent = walletMissing ? "—" : fmtNum(balance);
    }
    renderChip();
  }

  /* ---------- the member roll (insert-only) ---------- */
  function addToRoll(user) {
    var c = client();
    if (!c || !user) { return Promise.resolve(); }
    return c.from("uwe_members").insert({
      email: normEmail(user.email),
      auth_user_id: user.id,
      consent_given: true,
      consent_version: CONSENT_VERSION
    }).then(function () { /* duplicates are quietly skipped by the database */ },
            function () { /* the roll may not be connected yet; the account is real regardless */ });
  }

  /* ---------- wallet + ledger ---------- */
  function loadWallet() {
    var c = client();
    if (!c || !session) { return Promise.resolve(); }
    return c.rpc("uwe_ensure_wallet").then(function (res) {
      if (res.error) { throw res.error; }
      balance = Number(res.data) || 0;
      return c.from("uwe_ledger")
        .select("seq,kind,amount,balance_after,transfer_id,counterparty,seal_hash,seal_kind,prev_hash,entry_hash,created_at")
        .order("seq", { ascending: false }).limit(1);
    }).then(function (res) {
      if (res && !res.error && res.data && res.data.length) {
        headHash = res.data[0].entry_hash;
        headSeq = res.data[0].seq;
      } else { headHash = GENESIS; headSeq = 0; }
      walletReady = true; walletMissing = false;
      renderBalances(); renderDesk(); renderLedger();
    }).catch(function (err) {
      if (dbMissing(err)) {
        walletMissing = true; walletReady = false;
        renderBalances(); renderDesk(); renderLedger();
      }
    });
  }

  function renderLedger() {
    var list = $("ledger-list");
    var chainEl = $("chain-status");
    if (!list && !chainEl) { return; }
    var c = client();
    if (!c || !session) { return; }
    if (walletMissing) {
      if (list) { list.innerHTML = '<li><span>The ledger opens when the member database is connected.</span></li>'; }
      if (chainEl) { chainEl.textContent = ""; chainEl.className = ""; }
      return;
    }
    c.from("uwe_ledger")
      .select("seq,kind,amount,balance_after,transfer_id,counterparty,seal_hash,seal_kind,prev_hash,entry_hash,created_at")
      .order("seq", { ascending: true }).limit(500)
      .then(function (res) {
        if (res.error || !res.data) { return; }
        var rows = res.data;
        /* verify the whole chain on this device */
        var prev = GENESIS, runBal = 0, ok = true, i, e;
        var checks = rows.map(function (row) {
          return sha256Hex(canonical({
            user_id: session.user.id, seq: row.seq, kind: row.kind, amount: row.amount,
            balance_after: row.balance_after, transfer_id: row.transfer_id,
            counterparty: row.counterparty, seal_hash: row.seal_hash, prev_hash: row.prev_hash
          })).then(function (h) { return h === row.entry_hash; });
        });
        for (i = 0; i < rows.length; i++) {
          e = rows[i];
          if (e.prev_hash !== prev) { ok = false; break; }
          runBal += (e.kind === "sent" ? -e.amount : e.amount);
          if (e.balance_after !== runBal) { ok = false; break; }
          prev = e.entry_hash;
        }
        Promise.all(checks).then(function (results) {
          var hashesOk = results.every(function (x) { return x; });
          if (chainEl) {
            if (!rows.length) {
              chainEl.textContent = "No entries yet — your first sealed block opens the chain.";
              chainEl.className = "chain-ok";
            } else if (ok && hashesOk) {
              chainEl.textContent = "Chain verified — " + rows.length + (rows.length === 1 ? " entry" : " entries") +
                ", every hash links to the one before it.";
              chainEl.className = "chain-ok";
            } else {
              chainEl.textContent = "Chain check failed — this record does not verify. Nothing was changed; the desk has been told the truth about it here.";
              chainEl.className = "chain-bad";
            }
          }
        });
        if (list) {
          if (!rows.length) {
            list.innerHTML = '<li><span>No movements yet.</span><span>Balance 0</span></li>';
            return;
          }
          var latest = rows.slice(-10).reverse();
          list.innerHTML = latest.map(function (r) {
            var sign = r.kind === "sent" ? "−" : "+";
            var cls = r.kind === "sent" ? "amt" : "amt plus";
            var what = r.kind === "mined" ? "Mined — presence block" :
              r.kind === "sent" ? "Sent to " + esc(r.counterparty || "a member") :
              "Received from " + esc(r.counterparty || "a member");
            var seal = r.kind === "mined" ? "" :
              r.seal_kind === "photo" ? ' · <span title="Sealed with the sender\'s on-device photo hash">photographic seal</span>' :
              r.seal_kind === "device" ? ' · <span title="No camera was available; the sender confirmed by typing">seal: device confirmation (no camera)</span>' : "";
            var when = new Date(r.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
            return "<li><span>" + what + seal + '<br><span class="small">' + esc(when) + '</span></span>' +
              '<span class="' + cls + '">' + sign + fmtNum(r.amount) + " · bal " + fmtNum(r.balance_after) + "</span></li>";
          }).join("");
        }
      });
  }

  /* ---------- presence mining (the mining desk) ---------- */
  function miningStatus() {
    if (!session) { return "Signed out — mining is off"; }
    if (walletMissing) { return "Ledger not connected yet — see the note below"; }
    if (!walletReady) { return "Connecting to your wallet…"; }
    return document.visibilityState === "visible" ? "Mining — your presence is forming blocks" : "Paused — this tab is hidden";
  }
  function renderDesk() {
    var st = $("mine-status"); if (st) { st.textContent = miningStatus(); }
    var tm = $("mine-time"); if (tm) { tm.textContent = fmtClock(presentMs); }
    var bl = $("mine-blocks"); if (bl) { bl.textContent = String(blocksSession); }
    var er = $("mine-earned"); if (er) { er.textContent = fmtNum(earnedSession); }
    var into = presentMs - sealedMs;
    var remain = Math.max(0, UWE_BLOCK_MS - into);
    var nx = $("mine-next");
    if (nx) { nx.textContent = session && walletReady ? fmtClock(remain) + " of presence to the next block" : "—"; }
    var pf = $("mine-progress");
    if (pf) { pf.style.width = Math.min(100, (into / UWE_BLOCK_MS) * 100) + "%"; }
    var note = $("wallet-note");
    if (note) {
      note.textContent = walletMissing ?
        "Your account is real and you are signed in. The coin ledger itself connects when the member-database step (one SQL run, staged for the site owner) is done — until then presence is shown on this device but no coins are credited, and this desk will never pretend otherwise." : "";
    }
  }
  function sealBlock() {
    if (sealing || !session || !walletReady || walletMissing) { return; }
    if (presentMs - sealedMs < UWE_BLOCK_MS) { renderDesk(); return; }
    sealing = true;
    var c = client();
    var newSeq = headSeq + 1;
    var newBal = balance + UWE_COINS_PER_BLOCK;
    sha256Hex(canonical({
      user_id: session.user.id, seq: newSeq, kind: "mined", amount: UWE_COINS_PER_BLOCK,
      balance_after: newBal, transfer_id: "", counterparty: "", seal_hash: "", prev_hash: headHash
    })).then(function (hash) {
      return c.rpc("uwe_append_own", {
        p_kind: "mined", p_amount: UWE_COINS_PER_BLOCK, p_transfer_id: null,
        p_counterparty: null, p_entry_hash: hash, p_prev_hash: headHash,
        p_balance_after: newBal, p_seal_hash: null, p_seal_kind: null
      }).then(function (res) {
        if (res.error) { throw res.error; }
        balance = newBal; headHash = hash; headSeq = newSeq;
        sealedMs += UWE_BLOCK_MS; blocksSession += 1; earnedSession += UWE_COINS_PER_BLOCK;
        sSet("uweSealedMs", String(sealedMs)); sSet("uweBlocksSession", String(blocksSession));
        sSet("uweEarnedSession", String(earnedSession));
        sealing = false;
        renderBalances(); renderDesk(); renderLedger();
        sealBlock(); /* another block may already be due */
      });
    }).catch(function () {
      sealing = false;
      loadWallet(); /* re-sync the chain head, then the tick will retry */
    });
  }
  setInterval(function () {
    var now = Date.now();
    if (lastTick === null) { lastTick = now; return; }
    var delta = now - lastTick;
    lastTick = now;
    if (session && document.visibilityState === "visible") {
      presentMs += delta;
      sSet("uwePresentMs", String(presentMs));
      sealBlock();
    }
    if ($("mine-status")) { renderDesk(); }
  }, 1000);
  document.addEventListener("visibilitychange", function () { lastTick = Date.now(); renderDesk(); });

  /* ---------- auth: join / sign in / sign out ---------- */
  function authErrorText(err, mode) {
    var m = String((err && err.message) || err || "");
    if (/already registered|already been registered/i.test(m)) {
      return "This email is already a member — sign in instead.";
    }
    if (/invalid login credentials/i.test(m)) {
      return "That email and password don't match. Check them and try again — or join if you're new.";
    }
    if (/password should be at least/i.test(m)) { return m; }
    if (/unable to validate email|invalid format/i.test(m)) {
      return "That does not look like an email address. Please check it, for example name@example.com.";
    }
    return mode === "join" ? "We could not create the account just now. Please check your connection and try again." :
      "We could not sign you in just now. Please check your connection and try again.";
  }
  function wireJoin(ids) {
    var form = $(ids.form); if (!form) { return; }
    var emailEl = $(ids.email), pwEl = $(ids.password), nameEl = ids.name ? $(ids.name) : null,
        consentEl = $(ids.consent), status = $(ids.status), busy = false;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (busy) { return; }
      var email = normEmail(emailEl.value), pw = pwEl.value;
      status.textContent = "";
      if (!EMAIL_RE.test(email)) { status.textContent = "Please add a valid email address — it is your login."; emailEl.focus(); return; }
      if (!pw) { status.textContent = "Please choose a password."; pwEl.focus(); return; }
      if (!consentEl.checked) { status.textContent = "Please tick the consent line to join, or leave without joining."; consentEl.focus(); return; }
      var c = client();
      if (!c) { status.textContent = "The sign-in service could not be reached. Please try again in a moment."; return; }
      busy = true;
      var opts = { email: email, password: pw };
      if (nameEl && nameEl.value.trim()) { opts.options = { data: { display_name: nameEl.value.trim() } }; }
      c.auth.signUp(opts).then(function (res) {
        busy = false;
        if (res.error) { status.textContent = authErrorText(res.error, "join"); return; }
        var user = res.data && res.data.user;
        if (user && user.identities && user.identities.length === 0) {
          status.textContent = "This email is already a member — sign in instead.";
          return;
        }
        addToRoll(user).then(function () {
          if (res.data && res.data.session) {
            status.textContent = "Welcome to United World Earth — you're a member and signed in.";
          } else {
            status.textContent = "Your account is created. Check your email to confirm it, then sign in — your email is your login.";
          }
          form.reset();
        });
      }, function (err) { busy = false; status.textContent = authErrorText(err, "join"); });
    });
  }
  function wireSignIn(ids) {
    var form = $(ids.form); if (!form) { return; }
    var emailEl = $(ids.email), pwEl = $(ids.password), status = $(ids.status), busy = false;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (busy) { return; }
      var email = normEmail(emailEl.value), pw = pwEl.value;
      status.textContent = "";
      if (!EMAIL_RE.test(email)) { status.textContent = "Please add the email address you joined with."; emailEl.focus(); return; }
      if (!pw) { status.textContent = "Please add your password."; pwEl.focus(); return; }
      var c = client();
      if (!c) { status.textContent = "The sign-in service could not be reached. Please try again in a moment."; return; }
      busy = true;
      c.auth.signInWithPassword({ email: email, password: pw }).then(function (res) {
        busy = false;
        if (res.error) { status.textContent = authErrorText(res.error, "signin"); return; }
        status.textContent = "Signed in. Welcome back.";
        form.reset();
        if (res.data && res.data.user) { addToRoll(res.data.user); }
      }, function (err) { busy = false; status.textContent = authErrorText(err, "signin"); });
    });
  }
  function sendReset(email, status) {
    if (!EMAIL_RE.test(email)) { status.textContent = "Please add the email address you joined with, then tap Forgot password again."; return; }
    var c = client();
    if (!c) { status.textContent = "The sign-in service could not be reached. Please try again in a moment."; return; }
    status.textContent = "Sending your reset link\u2026";
    c.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/reset.html" }).then(function (res) {
      if (res.error) { status.textContent = authErrorText(res.error, "signin"); return; }
      status.textContent = "If that email has an account here, a password reset link is on its way. Open it to set a new password.";
    }, function (err) { status.textContent = authErrorText(err, "signin"); });
  }
  function wireForgot(linkId, emailId, statusId) {
    var link = $(linkId); if (!link) { return; }
    link.addEventListener("click", function (ev) {
      ev.preventDefault();
      var e = $(emailId), s = $(statusId);
      if (s) { sendReset(normEmail(e ? e.value : ""), s); }
    });
  }
  function signOut() {
    var c = client();
    if (!c) { return; }
    c.auth.signOut().then(function () { window.location.reload(); });
  }

  /* ---------- signed-in / signed-out surfaces ---------- */
  function renderSession() {
    renderChip(); renderBalances(); renderDesk();
    var askPanel = $("ask-panel");
    if (askPanel) {
      var joinWrap = $("ask-join-wrap"), memberWrap = $("ask-member-wrap");
      if (session) {
        askPanel.hidden = false;
        if (joinWrap) { joinWrap.hidden = true; }
        if (memberWrap) {
          memberWrap.hidden = false;
          var em = $("ask-member-email");
          if (em) { em.textContent = session.user.email; }
        }
      } else if (joinWrap && memberWrap) {
        memberWrap.hidden = true; joinWrap.hidden = false;
      }
    }
    var area = $("member-area"), forms = $("auth-forms");
    if (area && forms) {
      if (session) {
        area.hidden = false; forms.hidden = true;
        var me = $("m-email"); if (me) { me.textContent = session.user.email; }
        var nm = $("m-name");
        if (nm) {
          var dn = session.user.user_metadata && session.user.user_metadata.display_name;
          nm.textContent = dn ? "Welcome, " + dn + "." : "Welcome.";
        }
      } else { area.hidden = true; forms.hidden = false; }
    }
    if (session) { loadWallet(); } else { renderLedger(); }
  }


  /* ---------- the entrance login bubble (Trevor, Dec 11, 2026) ----------
     After the logo entrance animation, a transparent bubble rises over
     an animated starfield, the Earth (our emblem) floating at its
     center. Join or sign in inside it; entering takes you to the news
     scrolling dashboard (news.html). An invitation, never a gate:
     "Not now" is always a complete answer. */
  var bubbleEl = null, bubbleStars = null;
  function stopStars() { if (bubbleStars) { bubbleStars.stop(); bubbleStars = null; } }
  function startStars(canvas) {
    if (!canvas || !canvas.getContext) { return; }
    var ctx = canvas.getContext("2d");
    var w = 0, h = 0, stars = [], raf = 0, t0 = Date.now();
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    function size() {
      w = canvas.width = canvas.offsetWidth || window.innerWidth;
      h = canvas.height = canvas.offsetHeight || window.innerHeight;
      stars = [];
      var n = Math.min(190, Math.floor(w * h / 9000));
      for (var i = 0; i < n; i++) {
        stars.push({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.4 + 0.3, p: Math.random() * 6.283, s: 0.4 + Math.random() * 1.1, d: 2 + Math.random() * 7 });
      }
    }
    function draw() {
      var t = (Date.now() - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < stars.length; i++) {
        var st = stars[i];
        ctx.globalAlpha = 0.55 + 0.45 * Math.sin(t * st.s + st.p);
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(st.x, (st.y + t * st.d) % (h + 4), st.r, 0, 6.283);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (!reduced) { raf = requestAnimationFrame(draw); }
    }
    size(); draw();
    bubbleStars = { stop: function () { if (raf) { cancelAnimationFrame(raf); } } };
  }
  function closeBubble() {
    if (!bubbleEl) { return; }
    bubbleEl.hidden = true;
    stopStars();
    sSet("uweAskDismissed", "1");
    var askPanel = $("ask-panel");
    if (askPanel) { askPanel.hidden = true; }
  }
  function buildBubble() {
    if (bubbleEl) { return bubbleEl; }
    var overlay = document.createElement("div");
    overlay.className = "uwe-bubble-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Join or sign in to United World Earth");
    overlay.innerHTML =
      '<canvas class="uwe-stars" aria-hidden="true"></canvas>' +
      '<div class="uwe-bubble">' +
        '<button class="uwe-bubble-x" type="button" aria-label="Close">&times;</button>' +
        '<img class="uwe-bubble-emblem" src="assets/logo-emblem.webp" alt="The United World Earth emblem">' +
        '<p class="uwe-bubble-kicker">One World United</p>' +
        '<h2 class="uwe-bubble-title">Enter United World Earth</h2>' +
        '<div class="uwe-bubble-tabs">' +
          '<button type="button" class="bub-tab is-on" data-tab="join">Join</button>' +
          '<button type="button" class="bub-tab" data-tab="signin">Sign in</button>' +
        '</div>' +
        '<form class="join-form" id="bub-join-form" novalidate>' +
          '<div class="field"><label for="bub-j-email">Email address</label><input type="email" id="bub-j-email" autocomplete="email"></div>' +
          '<div class="field"><label for="bub-j-password">Password</label><input type="password" id="bub-j-password" autocomplete="new-password"></div>' +
          '<div class="check-field"><input type="checkbox" id="bub-consent"><label for="bub-consent">Add me to the United World Earth member roll and the United World Earth mailing list. I understand my email address is my login, and I can be removed at any time \u2014 the removal form is on the Join page.</label></div>' +
          '<p class="form-error" id="bub-j-status" role="alert"></p>' +
          '<button class="btn" type="submit">Join \u2014 it\u2019s free</button>' +
        '</form>' +
        '<form class="join-form" id="bub-signin-form" novalidate hidden>' +
          '<div class="field"><label for="bub-s-email">Email address</label><input type="email" id="bub-s-email" autocomplete="email"></div>' +
          '<div class="field"><label for="bub-s-password">Password</label><input type="password" id="bub-s-password" autocomplete="current-password"></div>' +
          '<p class="form-error" id="bub-s-status" role="alert"></p>' +
          '<p class="form-note"><a href="#" id="bub-forgot">Forgot password?</a></p>' +
          '<button class="btn" type="submit">Sign in</button>' +
        '</form>' +
        '<button class="btn ghost uwe-bubble-notnow" type="button">Not now</button>' +
        '<p class="form-note">The site is never gated \u2014 entering is an invitation, and the news is open to everyone.</p>' +
      '</div>';
    document.body.appendChild(overlay);
    bubbleEl = overlay;
    var jForm = overlay.querySelector("#bub-join-form");
    var sForm = overlay.querySelector("#bub-signin-form");
    var jStatus = overlay.querySelector("#bub-j-status");
    var sStatus = overlay.querySelector("#bub-s-status");
    var busy = false;
    function enterNews() {
      setTimeout(function () { window.location.href = "news.html"; }, 900);
    }
    var tabs = overlay.querySelectorAll(".bub-tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener("click", function () {
        for (var j = 0; j < tabs.length; j++) { tabs[j].classList.remove("is-on"); }
        this.classList.add("is-on");
        var join = this.getAttribute("data-tab") === "join";
        jForm.hidden = !join;
        sForm.hidden = join;
      });
    }
    overlay.querySelector(".uwe-bubble-x").addEventListener("click", closeBubble);
    overlay.querySelector(".uwe-bubble-notnow").addEventListener("click", closeBubble);
    overlay.addEventListener("click", function (ev) { if (ev.target === overlay) { closeBubble(); } });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && bubbleEl && !bubbleEl.hidden) { closeBubble(); }
    });
    jForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (busy) { return; }
      var email = normEmail(overlay.querySelector("#bub-j-email").value);
      var pw = overlay.querySelector("#bub-j-password").value;
      jStatus.textContent = "";
      if (!EMAIL_RE.test(email)) { jStatus.textContent = "Please add a valid email address \u2014 it is your login."; return; }
      if (!pw) { jStatus.textContent = "Please choose a password."; return; }
      if (!overlay.querySelector("#bub-consent").checked) { jStatus.textContent = "Please tick the consent line to join, or leave without joining."; return; }
      var c = client();
      if (!c) { jStatus.textContent = "The sign-in service could not be reached. Please try again in a moment."; return; }
      busy = true;
      c.auth.signUp({ email: email, password: pw }).then(function (res) {
        busy = false;
        if (res.error) { jStatus.textContent = authErrorText(res.error, "join"); return; }
        var user = res.data && res.data.user;
        if (user && user.identities && user.identities.length === 0) {
          jStatus.textContent = "This email is already a member \u2014 sign in instead.";
          return;
        }
        addToRoll(user).then(function () {
          if (res.data && res.data.session) {
            jStatus.textContent = "Welcome to United World Earth \u2014 taking you to the news\u2026";
            enterNews();
          } else {
            jStatus.textContent = "Your account is created. Check your email to confirm it, then sign in \u2014 your email is your login.";
          }
        });
      }, function (err) { busy = false; jStatus.textContent = authErrorText(err, "join"); });
    });
    sForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (busy) { return; }
      var email = normEmail(overlay.querySelector("#bub-s-email").value);
      var pw = overlay.querySelector("#bub-s-password").value;
      sStatus.textContent = "";
      if (!EMAIL_RE.test(email)) { sStatus.textContent = "Please add the email address you joined with."; return; }
      if (!pw) { sStatus.textContent = "Please add your password."; return; }
      var c = client();
      if (!c) { sStatus.textContent = "The sign-in service could not be reached. Please try again in a moment."; return; }
      busy = true;
      c.auth.signInWithPassword({ email: email, password: pw }).then(function (res) {
        busy = false;
        if (res.error) { sStatus.textContent = authErrorText(res.error, "signin"); return; }
        sStatus.textContent = "Signed in. Welcome back \u2014 taking you to the news\u2026";
        if (res.data && res.data.user) { addToRoll(res.data.user); }
        enterNews();
      }, function (err) { busy = false; sStatus.textContent = authErrorText(err, "signin"); });
    });
    var bForgot = overlay.querySelector("#bub-forgot");
    if (bForgot) { bForgot.addEventListener("click", function (ev) { ev.preventDefault(); sendReset(normEmail(overlay.querySelector("#bub-s-email").value), sStatus); }); }
    return overlay;
  }
  function openBubble() {
    if (session) { return; }
    if (sGet("uweAskDismissed")) { return; }
    var overlay = buildBubble();
    overlay.hidden = false;
    startStars(overlay.querySelector(".uwe-stars"));
    var em = overlay.querySelector("#bub-j-email");
    if (em) { setTimeout(function () { em.focus(); }, 400); }
  }

  /* ---------- homepage: logo entrance + the ask ---------- */
  function initIntro() {
    var intro = $("intro");
    var askPanel = $("ask-panel");
    function showAsk() {
      if (!askPanel || session) { if (askPanel) { renderSession(); } return; }
      if (sGet("uweAskDismissed")) { askPanel.hidden = true; return; }
      askPanel.hidden = false;
    }
    var notnow = $("ask-notnow");
    if (notnow) {
      notnow.addEventListener("click", function () {
        sSet("uweAskDismissed", "1");
        if (askPanel) { askPanel.hidden = true; }
      });
    }
    var memberClose = $("ask-member-close");
    if (memberClose) {
      memberClose.addEventListener("click", function () { if (askPanel) { askPanel.hidden = true; } });
    }
    if (!intro) { showAsk(); return; }
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || sGet("uweIntroSeen")) { intro.hidden = true; showAsk(); return; }
    intro.hidden = false;
    var finished = false;
    function finish() {
      if (finished) { return; }
      finished = true;
      sSet("uweIntroSeen", "1");
      intro.classList.add("done");
      setTimeout(function () { intro.hidden = true; }, 650);
      showAsk();
      setTimeout(openBubble, 850);
    }
    setTimeout(finish, 3400);
    intro.addEventListener("click", finish);
    var skip = $("intro-skip");
    if (skip) { skip.addEventListener("click", function (ev) { ev.stopPropagation(); finish(); }); }
    document.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { finish(); } });
  }

  /* ---------- wallet-to-wallet sends + the photographic seal ---------- */
  var pendingSend = null;   /* {to, amount, transferId} */
  var sealStream = null;
  function stopSealCamera() {
    if (sealStream) {
      sealStream.getTracks().forEach(function (t) { t.stop(); });
      sealStream = null;
    }
    var v = $("seal-video"); if (v) { v.srcObject = null; }
  }
  function wireSend() {
    var form = $("send-form"); if (!form) { return; }
    var toEl = $("send-email"), amtEl = $("send-amount"), status = $("send-status");
    var review = $("send-review"), reviewText = $("review-text");
    var sealStatus = $("seal-status"), video = $("seal-video");
    var captureBtn = $("seal-capture"), typeWrap = $("seal-type-wrap"),
        typeInput = $("seal-type-input"), typeBtn = $("seal-type-confirm");

    function resetReview() {
      pendingSend = null;
      stopSealCamera();
      if (review) { review.hidden = true; }
      if (video) { video.hidden = true; }
      if (captureBtn) { captureBtn.hidden = true; }
      if (typeWrap) { typeWrap.hidden = true; }
      if (sealStatus) { sealStatus.textContent = ""; }
    }
    var cancelBtn = $("send-cancel");
    if (cancelBtn) { cancelBtn.addEventListener("click", function () { resetReview(); status.textContent = "Send cancelled — no coins moved."; }); }

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      status.textContent = "";
      resetReview();
      if (!session) { status.textContent = "Sign in first — sends happen from your wallet."; return; }
      if (walletMissing) { status.textContent = "Sends open when the member database is connected."; return; }
      var to = normEmail(toEl.value);
      var amount = parseInt(amtEl.value, 10);
      if (!EMAIL_RE.test(to)) { status.textContent = "Please add the recipient's login email."; toEl.focus(); return; }
      if (to === normEmail(session.user.email)) { status.textContent = "You can't send coins to yourself."; return; }
      if (!amount || amount < 1) { status.textContent = "Please add a whole number of coins, at least 1."; amtEl.focus(); return; }
      if (amount > balance) { status.textContent = "That's more than your balance of " + fmtNum(balance) + " coins — no coins were sent."; return; }
      pendingSend = { to: to, amount: amount, transferId: null };
      reviewText.innerHTML = "You are sending <strong>" + fmtNum(amount) + " United World Earth Coins</strong> to <strong>" +
        esc(to) + "</strong>. Your balance after: <strong>" + fmtNum(balance - amount) + "</strong> coins. " +
        "The send is sealed at the moment of the transaction (next step) and written as a chained pair of ledger entries — one in your wallet, one in theirs.";
      review.hidden = false;
      review.scrollIntoView({ block: "nearest" });
    });

    var sealStart = $("seal-start");
    if (sealStart) {
      sealStart.addEventListener("click", function () {
        if (!pendingSend) { return; }
        sealStatus.textContent = "Opening your camera…";
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          showTypedFallback("This device or browser has no camera available.");
          return;
        }
        navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false })
          .then(function (stream) {
            sealStream = stream;
            video.srcObject = stream;
            video.hidden = false;
            captureBtn.hidden = false;
            if (typeWrap) { typeWrap.hidden = true; }
            sealStatus.textContent = "Your camera is live on this device only. The photo is never uploaded — only its SHA-256 fingerprint seals the send.";
          })
          .catch(function () { showTypedFallback("Camera permission was not given, or no camera was found."); });
      });
    }
    function showTypedFallback(why) {
      stopSealCamera();
      if (video) { video.hidden = true; }
      if (captureBtn) { captureBtn.hidden = true; }
      if (typeWrap) { typeWrap.hidden = false; }
      sealStatus.textContent = why + " You can still send: type SEND below to confirm. The ledger entry will be marked honestly — seal: device confirmation (no camera). No photo will be pretended.";
    }
    if (captureBtn) {
      captureBtn.addEventListener("click", function () {
        if (!pendingSend || !sealStream) { return; }
        captureBtn.disabled = true;
        sealStatus.textContent = "Checking presence and sealing…";
        var doCapture = function () {
          var canvas = document.createElement("canvas");
          canvas.width = video.videoWidth || 640;
          canvas.height = video.videoHeight || 480;
          canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            if (!blob) { showTypedFallback("The photo could not be captured."); captureBtn.disabled = false; return; }
            blob.arrayBuffer().then(function (buf) {
              return sha256Buf(buf);
            }).then(function (hash) {
              stopSealCamera();
              sealStatus.textContent = "Photographic seal captured on this device. The photo itself never left it — only its fingerprint goes into the ledger.";
              executeSend({ hash: hash, kind: "photo" });
              captureBtn.disabled = false;
            });
          }, "image/jpeg", 0.85);
        };
        if ("FaceDetector" in window) {
          try {
            new window.FaceDetector().detect(video).then(function (faces) {
              if (!faces.length) {
                sealStatus.textContent = "The photographic AI check could not find a face in frame. Center your face and try the seal again — or cancel and use the typed confirmation.";
                captureBtn.disabled = false;
                return;
              }
              sealStatus.textContent = "Photographic AI check: a face is present in frame. Sealing…";
              doCapture();
            }).catch(function () { doCapture(); });
          } catch (e) { doCapture(); }
        } else {
          sealStatus.textContent = "This browser does not support the on-device face check, so no face check ran — the photo hash still seals the send.";
          doCapture();
        }
      });
    }
    if (typeBtn) {
      typeBtn.addEventListener("click", function () {
        if (!pendingSend) { return; }
        if (String(typeInput.value || "").trim().toUpperCase() !== "SEND") {
          sealStatus.textContent = "Please type SEND exactly, to confirm this send without a camera.";
          typeInput.focus();
          return;
        }
        executeSend({ hash: null, kind: "device" });
      });
    }
    function executeSend(seal) {
      var c = client();
      var send = pendingSend;
      if (!c || !send || !session) { return; }
      send.transferId = (crypto.randomUUID ? crypto.randomUUID() :
        "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (ch) {
          var r = Math.random() * 16 | 0;
          return (ch === "x" ? r : (r & 0x3 | 0x8)).toString(16);
        }));
      var newSeq = headSeq + 1;
      var newBal = balance - send.amount;
      sha256Hex(canonical({
        user_id: session.user.id, seq: newSeq, kind: "sent", amount: send.amount,
        balance_after: newBal, transfer_id: send.transferId, counterparty: send.to,
        seal_hash: seal.hash || "", prev_hash: headHash
      })).then(function (hash) {
        return c.rpc("uwe_transfer", {
          p_to_email: send.to, p_amount: send.amount, p_transfer_id: send.transferId,
          p_entry_hash: hash, p_prev_hash: headHash, p_balance_after: newBal,
          p_seal_hash: seal.hash, p_seal_kind: seal.kind
        }).then(function (res) {
          if (res.error) { throw res.error; }
          balance = newBal; headHash = hash; headSeq = newSeq;
          status.textContent = "Sent — " + fmtNum(send.amount) + " coins to " + send.to +
            ", sealed and chained in both wallets. Your new balance: " + fmtNum(balance) + ".";
          form.reset();
          resetReview();
          renderBalances(); renderLedger();
        });
      }).catch(function (err) {
        var m = String((err && err.message) || "");
        status.textContent = /member yet|Not enough|yourself|chain head|seal/i.test(m) ?
          m.replace(/^.*?:\s*/, "") :
          "The send did not go through — no coins moved. Please try again in a moment.";
        resetReview();
        loadWallet();
      });
    }
  }

  /* ---------- removal requests (the project's established table) ---------- */
  function wireRemoval() {
    var form = $("removal-form"); if (!form) { return; }
    var emailEl = $("r-email"), status = $("r-status"), busy = false;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (busy) { return; }
      var email = normEmail(emailEl.value);
      if (!EMAIL_RE.test(email)) { status.textContent = "Please add the email address you joined with."; emailEl.focus(); return; }
      busy = true;
      fetch(SB_URL + "/rest/v1/owu_removal_requests", {
        method: "POST",
        headers: {
          "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY,
          "Content-Type": "application/json", "Prefer": "return=minimal"
        },
        body: JSON.stringify({ email: email })
      }).then(function (r) {
        busy = false;
        if (r.ok) {
          status.textContent = "Your removal request has been received. If that address is on the roll, it will be removed.";
          form.reset();
        } else {
          status.textContent = "The request could not be sent just now. Please try again in a moment.";
        }
      }).catch(function () {
        busy = false;
        status.textContent = "The request could not be sent just now. Please try again in a moment.";
      });
    });
  }

  /* ---------- public issuance counter (Currency page) ---------- */
  function loadStats() {
    var minedEl = $("stat-mined"); if (!minedEl) { return; }
    fetch(SB_URL + "/rest/v1/uwe_stats?select=total_mined,coins_in_wallets,wallets", {
      headers: { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY }
    }).then(function (r) { if (!r.ok) { throw new Error("stats"); } return r.json(); })
      .then(function (rows) {
        if (!rows || !rows.length) { throw new Error("stats"); }
        var s = rows[0];
        minedEl.textContent = fmtNum(Number(s.total_mined) || 0);
        var w = $("stat-wallets"); if (w) { w.textContent = fmtNum(Number(s.coins_in_wallets) || 0); }
        var n = $("stat-count"); if (n) { n.textContent = fmtNum(Number(s.wallets) || 0); }
        var note = $("stats-note");
        if (note) { note.textContent = "Live from the platform's own ledger — aggregate totals only. This record shows counts, never anything about any member."; }
      })
      .catch(function () {
        minedEl.textContent = "—";
        var note = $("stats-note");
        if (note) { note.textContent = "The issuance counter reads live from the ledger once the member database is connected (one staged SQL run). Until then it shows nothing rather than a made-up number."; }
      });
  }

  /* ---------- wire everything ---------- */
  wireJoin({ form: "ask-form", email: "ask-email", password: "ask-password", consent: "ask-consent", status: "ask-status" });
  wireJoin({ form: "join-form", email: "j-email", password: "j-password", name: "j-name", consent: "j-consent", status: "j-status" });
  wireSignIn({ form: "signin-form", email: "s-email", password: "s-password", status: "s-status" });
  wireForgot("s-forgot", "s-email", "s-status");
  wireSend();
  wireRemoval();
  loadStats();
  var so = $("m-signout"); if (so) { so.addEventListener("click", signOut); }
  var aso = $("ask-signout"); if (aso) { aso.addEventListener("click", signOut); }

  var c0 = client();
  if (c0) {
    c0.auth.getSession().then(function (res) {
      session = (res.data && res.data.session) || null;
      renderSession();
      initIntro();
    });
    c0.auth.onAuthStateChange(function (_event, sess) {
      session = sess || null;
      walletReady = false;
      renderSession();
    });
  } else {
    renderSession();
    initIntro();
  }
  renderDesk();
})();
