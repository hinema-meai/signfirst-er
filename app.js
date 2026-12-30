/* SignFirst ER - app.js
 * Plain browser JavaScript, no build step, no external libraries.
 *
 * Two engines behind one interface:
 *   MockEngine : 100% local, sample transcripts, no network, no API keys.
 *   LiveEngine : Sign-Speak IRIS 5 over WebRTC (client secret from our serverless function).
 * Switch with ?mode=live (see README.md). Default is mock.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);

  var CONFIG = {
    mode: params.get('mode') === 'live' ? 'live' : 'mock',
    clientSecretEndpoint: params.get('endpoint') || '/api/client-secret',
    apiBase: 'https://api.sign-speak.com/v1',
    model: 'iris.5.glance',
    language: 'ase',
    maxSessionMs: 5 * 60 * 1000,
    simulatedDelayMs: 650,
    liveTranscriptTimeoutMs: 15000
  };

  // ---------------------------------------------------------------------------
  // Sample data (simulated mode only; all responses are fictional)
  // ---------------------------------------------------------------------------
  var MOCK = {
    name: { text: 'Jamie Rivera', raw: 'J-A-M-I-E R-I-V-E-R-A', confidence: 'high' },
    reason: { text: 'I have had chest pain since this morning and I feel short of breath.', confidence: 'high' },
    hurt: { text: 'It hurts on the left side of my chest.', confidence: 'high', location: 'Chest' },
    allergies: { text: 'No allergies.', confidence: 'high' },
    medicines: { text: 'I take metoprolol, 25 milligrams, every morning.', confidence: 'medium' },
    replies: [
      'It hurts more when I take a deep breath.',
      "Yes, that's right.",
      'Please use the ASL interpreter when the doctor comes.'
    ]
  };

  var AREAS = ['Head', 'Chest', 'Stomach', 'Back', 'Arm', 'Leg', 'All over'];

  var QUESTIONS = [
    {
      id: 'name', n: 1,
      title: 'What is your name?',
      hint: 'Fingerspell your name, or type it below.',
      placeholder: 'Type your name',
      highRisk: false
    },
    {
      id: 'reason', n: 2,
      title: 'What brings you to the ER today?',
      hint: 'Tell us what is wrong, and when it started.',
      placeholder: 'Type your answer',
      highRisk: false
    },
    {
      id: 'hurt', n: 3,
      title: 'Where does it hurt, and how bad is the pain?',
      hint: 'Sign where it hurts, or tap a body area. Then tap a pain number from 0 to 10.',
      placeholder: 'Add details (optional)',
      highRisk: false,
      special: 'pain'
    },
    {
      id: 'allergies', n: 4,
      title: 'Do you have any allergies?',
      hint: 'Sign your answer. We will read it back to you to check.',
      placeholder: 'Type allergies, or "No allergies"',
      highRisk: true
    },
    {
      id: 'medicines', n: 5,
      title: 'What medicines do you take?',
      hint: 'Sign your medicines, and how often you take them.',
      placeholder: 'Type medicines',
      highRisk: true
    }
  ];

  // ---------------------------------------------------------------------------
  // Engines
  // ---------------------------------------------------------------------------
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function MockEngine() {
    this.kind = 'mock';
    this.replyIndex = 0;
  }
  MockEngine.prototype.begin = function () { return Promise.resolve(); };
  MockEngine.prototype.end = function (slot) {
    var self = this;
    return delay(CONFIG.simulatedDelayMs).then(function () {
      if (slot === 'reply') {
        var text = MOCK.replies[self.replyIndex % MOCK.replies.length];
        self.replyIndex += 1;
        return { text: text, confidence: 'high' };
      }
      var m = MOCK[slot] || { text: '', confidence: 'high' };
      return { text: m.text, raw: m.raw || '', confidence: m.confidence || 'high', location: m.location || null };
    });
  };
  MockEngine.prototype.close = function () { return Promise.resolve(); };

  // Live mode plumbing for the Sign-Speak IRIS 5 realtime API.
  // Follows docs.sign-speak.com/guides/realtime (checked 2026-12-30):
  //   1. Our serverless function mints a client secret:
  //      POST /v1/realtime/client_secrets {"session":{"modalities":["slr"],"slr":{"model":"iris.5.glance"}}}
  //      -> {client_secret:{value:"s8k_cs_..."}, ice_servers:[...], ...}
  //   2. Browser builds an offer (audio section first, then video) and posts it to
  //      POST /v1/realtime/calls (Authorization: Bearer s8k_cs_..., application/sdp) -> 201 + answer SDP.
  //   3. Data channel "sign-speak-events": wait for session.admitted, then send
  //      {event_id, type:"slr.start"} / {event_id, type:"slr.stop"}; the final text
  //      arrives as slr.transcript.done {text, confidence}.
  function LiveEngine(cfg) {
    this.kind = 'live';
    this.cfg = cfg;
    this.pc = null;
    this.dc = null;
    this.stream = null;
    this.pending = null;
    this.sessionTimer = null;
    this.sessionStart = 0;
    this.admitted = false;
    this.admitWaiter = null;
    this.lastError = null;
    this.reportedSeconds = 0;
  }

  function newEventId() {
    if (window.crypto && window.crypto.randomUUID) { return window.crypto.randomUUID(); }
    return 'evt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function confidenceLabel(score) {
    if (typeof score === 'string') { return score; }
    if (typeof score !== 'number' || isNaN(score)) { return 'high'; }
    if (score >= 0.6) { return 'high'; }
    if (score >= 0.35) { return 'medium'; }
    return 'low';
  }

  LiveEngine.prototype.connect = function () {
    var self = this;
    if (this.pc && ['connected', 'connecting', 'new'].indexOf(this.pc.connectionState) !== -1) {
      return this._ensureDcOpen();
    }
    var passcode = window.sessionStorage.getItem('sf_passcode') || params.get('pass') || '';
    if (!passcode) { return Promise.reject(new Error('Demo passcode is required for live mode. Open this page with the passcode link.')); }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('Camera access is not available in this browser.'));
    }
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }).then(function (stream) {
      self.stream = stream;
      return fetch(self.cfg.clientSecretEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
        body: JSON.stringify({ purpose: 'signfirst-er' })
      });
    }).then(function (res) {
      if (!res.ok) {
        if (res.status === 429) { throw new Error('Demo session quota is used up. Continue in simulated mode.'); }
        if (res.status === 401 || res.status === 403) { throw new Error('Demo passcode was not accepted.'); }
        throw new Error('Could not get a session secret (' + res.status + ').');
      }
      return res.json();
    }).then(function (body) {
      var secret = body.client_secret || body.value || body.secret;
      if (secret && typeof secret === 'object') { secret = secret.value; }
      if (!secret || String(secret).indexOf('s8k_cs_') !== 0) {
        throw new Error('Unexpected client secret response.');
      }
      return self._openPeer(secret, body.ice_servers || []);
    }).catch(function (err) {
      return self.close().then(function () { throw err; });
    });
  };

  LiveEngine.prototype._openPeer = function (clientSecret, iceServers) {
    var self = this;
    var pc = new RTCPeerConnection({ iceServers: iceServers || [] });
    this.pc = pc;
    this.admitted = false;
    // Sign-Speak reads the first media section as audio and the second as video.
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.stream.getVideoTracks().forEach(function (t) { pc.addTrack(t, self.stream); });
    this.dc = pc.createDataChannel('sign-speak-events');
    this.dc.onmessage = function (ev) { self._handle(ev); };
    pc.addEventListener('connectionstatechange', function () {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        self._fail(new Error('Live session ' + pc.connectionState + '.'));
      }
    });
    return pc.createOffer().then(function (offer) {
      return pc.setLocalDescription(offer);
    }).then(function () {
      // Wait for ICE gathering so the offer carries our candidates (no trickle).
      return new Promise(function (resolve) {
        if (pc.iceGatheringState === 'complete') { resolve(); return; }
        var done = false;
        var fin = function () { if (!done) { done = true; resolve(); } };
        pc.addEventListener('icegatheringstatechange', function () {
          if (pc.iceGatheringState === 'complete') { fin(); }
        });
        setTimeout(fin, 3000);
      });
    }).then(function () {
      return fetch(self.cfg.apiBase + '/realtime/calls', {
        method: 'POST',
        headers: { 'content-type': 'application/sdp', authorization: 'Bearer ' + clientSecret },
        body: pc.localDescription.sdp
      });
    }).then(function (ans) {
      if (ans.status !== 201) { throw new Error('Realtime call failed (' + ans.status + ').'); }
      return ans.text();
    }).then(function (sdp) {
      return pc.setRemoteDescription({ type: 'answer', sdp: sdp });
    }).then(function () {
      self.sessionStart = Date.now();
      self.sessionTimer = setTimeout(function () { self._autoStop(); }, self.cfg.maxSessionMs);
      return self._ensureDcOpen();
    });
  };

  LiveEngine.prototype._ensureDcOpen = function () {
    var self = this;
    if (this.dc && this.dc.readyState === 'open') { return Promise.resolve(); }
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      var iv = setInterval(function () {
        if (self.dc && self.dc.readyState === 'open') { clearInterval(iv); resolve(); }
        else if (Date.now() - t0 > 8000) { clearInterval(iv); reject(new Error('Live session did not open.')); }
      }, 100);
    });
  };

  LiveEngine.prototype._waitAdmitted = function () {
    var self = this;
    if (this.admitted) { return Promise.resolve(); }
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        self.admitWaiter = null;
        reject(new Error('The live session is still in the waiting room.'));
      }, 30000);
      self.admitWaiter = {
        resolve: function () { clearTimeout(timer); resolve(); },
        reject: function (e) { clearTimeout(timer); reject(e); }
      };
    });
  };

  LiveEngine.prototype._send = function (evt) {
    var msg = { event_id: newEventId() };
    for (var k in evt) { if (Object.prototype.hasOwnProperty.call(evt, k)) { msg[k] = evt[k]; } }
    this.dc.send(JSON.stringify(msg));
  };

  LiveEngine.prototype.begin = function () {
    var self = this;
    this.pending = null;
    this.lastError = null;
    return this.connect().then(function () {
      return self._waitAdmitted();
    }).then(function () {
      self._send({ type: 'slr.start' });
    });
  };

  LiveEngine.prototype.end = function () {
    var self = this;
    if (!this.dc || this.dc.readyState !== 'open') {
      return Promise.reject(new Error('Live session is not open.'));
    }
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        self.pending = null;
        reject(new Error('No transcript arrived in time.'));
      }, self.cfg.liveTranscriptTimeoutMs);
      self.pending = {
        resolve: function (v) { clearTimeout(timer); resolve(v); },
        reject: function (e) { clearTimeout(timer); reject(e); }
      };
      self._send({ type: 'slr.stop' });
    });
  };

  LiveEngine.prototype._handle = function (ev) {
    var msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    var type = msg.type || msg.event || '';
    if (type === 'session.admitted') {
      this.admitted = true;
      if (this.admitWaiter) { var w = this.admitWaiter; this.admitWaiter = null; w.resolve(); }
      return;
    }
    if (type === 'error') {
      var m = (msg.error && (msg.error.message || msg.error.code)) || msg.message || 'Live session error.';
      this.lastError = new Error(String(m));
      this._fail(this.lastError);
      return;
    }
    if (type === 'slr.transcript.done' && this.pending) {
      var text = msg.text || (msg.transcript && (msg.transcript.text || msg.transcript)) || (msg.data && msg.data.text) || '';
      var p = this.pending;
      this.pending = null;
      p.resolve({ text: String(text), confidence: confidenceLabel(msg.confidence) });
      return;
    }
    // The server reports billed input seconds after each utterance (usage.update).
    // Send the increase to our serverless function so its minute budget stays accurate.
    if (type === 'usage.update') {
      var secs = msg.usage && typeof msg.usage.input_seconds === 'number' ? msg.usage.input_seconds : null;
      if (secs !== null && secs > this.reportedSeconds) {
        var deltaMin = (secs - this.reportedSeconds) / 60;
        this.reportedSeconds = secs;
        this._reportUsage(deltaMin);
      }
    }
  };

  LiveEngine.prototype._reportUsage = function (minutes) {
    var passcode = window.sessionStorage.getItem('sf_passcode') || params.get('pass') || '';
    var endpoint = String(this.cfg.clientSecretEndpoint || '');
    var reportUrl = endpoint.replace(/\/client-secret$/, '/session-report');
    if (!passcode || reportUrl === endpoint) { return; }
    try {
      fetch(reportUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
        body: JSON.stringify({ minutes: minutes }),
        keepalive: true
      }).catch(function () { /* budget report is best effort */ });
    } catch (e) { /* ignore */ }
  };

  LiveEngine.prototype._fail = function (err) {
    if (this.pending) { var p = this.pending; this.pending = null; p.reject(err); }
    if (this.admitWaiter) { var w = this.admitWaiter; this.admitWaiter = null; w.reject(err); }
  };

  LiveEngine.prototype._autoStop = function () {
    if (this.dc && this.dc.readyState === 'open') {
      try { this._send({ type: 'slr.stop' }); } catch (e) { /* ignore */ }
    }
  };

  LiveEngine.prototype.close = function () {
    clearTimeout(this.sessionTimer);
    try { if (this.dc) { this.dc.close(); } } catch (e) { /* ignore */ }
    try { if (this.pc) { this.pc.close(); } } catch (e) { /* ignore */ }
    if (this.stream) { this.stream.getTracks().forEach(function (t) { t.stop(); }); }
    this.pc = null; this.dc = null; this.stream = null;
    this.admitted = false;
    this.reportedSeconds = 0;
    if (this.admitWaiter) { var w = this.admitWaiter; this.admitWaiter = null; w.reject(new Error('Live session closed.')); }
    if (this.pending) { var p = this.pending; this.pending = null; p.reject(new Error('Live session closed.')); }
    return Promise.resolve();
  };

  // ---------------------------------------------------------------------------
  // DOM helpers
  // ---------------------------------------------------------------------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var announceTimer = null;
  function announce(msg) {
    var el = $('#liveStatus');
    if (!el) { return; }
    el.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(function () { el.textContent = msg; }, 25);
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  var FONT_SCALES = [18, 21, 24, 28, 32, 36];
  var fontIndex = 0;

  var state = {
    step: 0,             // 0 welcome, 1..5 questions, 6 review, 7 sent
    maxStep: 6,
    inputMode: 'asl',    // 'asl' | 'type'
    answers: {},         // id -> { text, raw, confidence, teachback, location, pain }
    currentFor: null,
    current: null,       // { text, raw, confidence, teachback }
    hurt: { location: null, pain: null },
    capturing: false,
    sentPayload: null
  };

  var talk = { capturing: false, capturedText: '', confirmed: false };

  var engine = CONFIG.mode === 'live' ? new LiveEngine(CONFIG) : new MockEngine();

  function currentQuestion() {
    return QUESTIONS[state.step - 1] || null;
  }

  function engineErrorHost() {
    var host = $('#engineError');
    if (!host) {
      host = document.createElement('div');
      host.id = 'engineError';
      host.className = 'teachback';
      host.setAttribute('role', 'alert');
      host.hidden = true;
      var main = $('#main');
      main.insertBefore(host, main.firstChild);
    }
    return host;
  }

  function handleEngineFailure(err) {
    var host = engineErrorHost();
    host.hidden = false;
    host.innerHTML =
      '<p>Live session problem: ' + esc(err && err.message ? err.message : String(err)) + '</p>' +
      '<div class="row"><button type="button" id="fallbackBtn" class="btn primary">Continue in demo mode</button></div>';
    $('#fallbackBtn').addEventListener('click', function () {
      engine = new MockEngine();
      setModeBadge();
      host.hidden = true;
      announce('Simulated mode is ready.');
      render();
    });
    announce('Live session problem. ' + (err && err.message ? err.message : ''));
  }

  function setModeBadge() {
    var badge = $('#modeBadge');
    var foot = $('#footerMode');
    if (engine.kind === 'live') {
      badge.textContent = 'LIVE: Sign-Speak IRIS 5';
      badge.classList.add('live');
      foot.textContent = 'Live mode: signing video is streamed to Sign-Speak for recognition only while a session is open.';
    } else {
      badge.textContent = 'DEMO MODE: simulated IRIS 5';
      badge.classList.remove('live');
      foot.textContent = 'Simulated mode: no video leaves this browser and no API key is used.';
    }
  }

  // ---------------------------------------------------------------------------
  // Progress
  // ---------------------------------------------------------------------------
  function updateProgress() {
    var step = state.step;
    var bar = $('#progressbar');
    var fill = $('#progressFill');
    var label = $('#progressLabel');
    var value = step > state.maxStep ? state.maxStep : step;
    bar.setAttribute('aria-valuenow', String(value));
    bar.setAttribute('aria-valuemax', String(state.maxStep));
    fill.style.width = (value / state.maxStep * 100) + '%';
    if (step === 0) { label.textContent = 'Welcome'; }
    else if (step >= 1 && step <= 5) { label.textContent = 'Question ' + step + ' of 5'; }
    else if (step === 6) { label.textContent = 'Review summary'; }
    else { label.textContent = 'Sent to triage nurse'; }
  }

  // ---------------------------------------------------------------------------
  // Render: welcome
  // ---------------------------------------------------------------------------
  function renderWelcome() {
    $('#screen').innerHTML =
      '<section class="card hero-card" aria-labelledby="welcomeTitle">' +
        '<p class="eyebrow">Sign-Speak IRIS 5 Hackathon demo</p>' +
        '<h1 id="welcomeTitle">Sign first. Not last.</h1>' +
        '<p class="hero-lead">An ASL-first emergency check-in. Answer five triage questions by signing. IRIS 5 turns your signing into English text in real time, and the nurse gets a ready-to-read handoff summary.</p>' +
        '<div class="choice-grid">' +
          '<button type="button" id="useAsl" class="choice-btn primary-choice"><strong>Use ASL</strong><span>Start the signing check-in. No typing needed.</span></button>' +
          '<button type="button" id="useType" class="choice-btn"><strong>Type instead</strong><span>Same questions, keyboard only.</span></button>' +
        '</div>' +
        '<div class="notice">' +
          '<p><strong>ASL and English only.</strong> This demo runs in simulated mode: transcripts are sample answers and no video leaves your browser. In live mode, video is sent to Sign-Speak for recognition only while you are signing.</p>' +
        '</div>' +
      '</section>';
    $('#useAsl').addEventListener('click', function () {
      state.inputMode = 'asl';
      state.step = 1;
      announce('ASL check-in started. Question 1 of 5.');
      render();
    });
    $('#useType').addEventListener('click', function () {
      state.inputMode = 'type';
      state.step = 1;
      announce('Typing mode. Question 1 of 5.');
      render();
    });
  }

  // ---------------------------------------------------------------------------
  // Render: question
  // ---------------------------------------------------------------------------
  function aslAreaHtml(q) {
    return (
      '<div class="sign-area">' +
        '<div class="camera" id="camera" aria-hidden="true">' +
          '<span class="camera-label">DEMO CAMERA</span>' +
          '<div class="scan-frame"></div>' +
          '<svg class="camera-idle-person" viewBox="0 0 80 100"><circle cx="40" cy="22" r="14" fill="#67e8f9" opacity="0.7"></circle><path d="M12 98c0-21 13-33 28-33s28 12 28 33" fill="none" stroke="#67e8f9" stroke-width="7" opacity="0.7"></path></svg>' +
          '<div class="bars"><span></span><span></span><span></span><span></span><span></span></div>' +
          '<p class="cam-status" id="camStatus" role="status" aria-live="polite">Camera off. Press Start signing to begin.</p>' +
        '</div>' +
        '<div class="sign-controls">' +
          '<button type="button" id="signBtn" class="btn primary big">Start signing</button>' +
          '<button type="button" id="avatarBtn" class="btn ghost" aria-pressed="false">Show signing avatar</button>' +
          '<button type="button" id="typeBtn" class="btn ghost">Type instead</button>' +
        '</div>' +
      '</div>'
    );
  }

  function hurtExtrasHtml() {
    var areas = AREAS.map(function (a) {
      var pressed = state.hurt.location === a ? 'true' : 'false';
      return '<button type="button" class="chip area-chip" data-area="' + esc(a) + '" aria-pressed="' + pressed + '">' + esc(a) + '</button>';
    }).join('');
    var pains = '';
    for (var i = 0; i <= 10; i++) {
      var p = state.hurt.pain === i ? 'true' : 'false';
      pains += '<button type="button" class="pain-btn" data-pain="' + i + '" aria-pressed="' + p + '" aria-label="' + i + ' out of 10">' + i + '</button>';
    }
    return (
      '<div id="hurtExtras">' +
        '<span class="field-label" id="areaLabel">Where does it hurt? Tap one</span>' +
        '<div class="chip-row" role="group" aria-labelledby="areaLabel">' + areas + '</div>' +
        '<span class="field-label" id="painLabel">Pain now, from 0 to 10. Tap one</span>' +
        '<div class="pain-grid" role="group" aria-labelledby="painLabel">' + pains + '</div>' +
      '</div>'
    );
  }

  function renderQuestion() {
    var q = currentQuestion();
    if (state.currentFor !== q.id) {
      state.currentFor = q.id;
      state.current = { text: '', raw: '', confidence: null, teachback: false };
    }
    var cur = state.current;
    var useAsl = state.inputMode === 'asl';

    var html = '<section class="card question-card" aria-labelledby="qTitle">' +
      '<p class="eyebrow">Question ' + q.n + ' of 5' + (q.highRisk ? ' - safety check' : '') + '</p>' +
      '<h1 id="qTitle">' + esc(q.title) + '</h1>' +
      '<p class="hint">' + esc(q.hint) + '</p>';

    if (useAsl) {
      html += aslAreaHtml(q);
    } else {
      html += '<div class="notice"><p><strong>Typing mode.</strong> Type your answer below. ' +
        '<button type="button" id="useSignBtn" class="btn small">Use signing instead</button></p></div>';
    }

    html += '<div class="answer">' +
      '<h3>IRIS 5 transcript</h3>' +
      '<p id="transcript" class="transcript' + (cur.text ? '' : ' empty') + '" aria-live="polite">' +
        (cur.text ? 'Transcript: ' + esc(cur.text) : 'Nothing captured yet.') +
      '</p>' +
      '<p id="rawLine" class="raw-line"' + (cur.raw ? '' : ' hidden') + '>' + (cur.raw ? 'Fingerspelled: ' + esc(cur.raw) : '') + '</p>' +
      '<label for="answerInput">Check or edit your answer</label>' +
      '<textarea id="answerInput" rows="2" placeholder="' + esc(q.placeholder) + '">' + esc(cur.text) + '</textarea>';

    if (q.special === 'pain') { html += hurtExtrasHtml(); }

    html += '<p class="confidence"><span id="confidenceBadge" class="badge hidden"></span></p>';
    html += '</div>';

    html += '<div id="teachback" class="teachback"' + (q.highRisk && cur.text && !cur.teachback ? '' : ' hidden') + '>' +
      '<p id="tbText">You said: "' + esc(cur.text) + '" Is this right?</p>' +
      '<div class="row">' +
        '<button type="button" id="tbYes" class="btn primary">Yes, that\'s right</button>' +
        '<button type="button" id="tbAgain" class="btn">Sign again</button>' +
      '</div>' +
    '</div>';

    html += '<div class="nav-row">' +
      '<button type="button" id="backBtn" class="btn">Back</button>' +
      '<button type="button" id="confirmBtn" class="btn primary big"' + (canConfirm(q) ? '' : ' disabled') + '>Looks right, continue</button>' +
    '</div></section>';

    $('#screen').innerHTML = html;
    wireQuestion(q);
    paintConfidence();
  }

  function canConfirm(q) {
    var cur = state.current;
    if (!cur || !cur.text || !cur.text.trim()) { return false; }
    if (q.special === 'pain' && state.hurt.pain === null) { return false; }
    if (q.highRisk && !cur.teachback) { return false; }
    if (state.capturing) { return false; }
    return true;
  }

  function refreshConfirm() {
    var q = currentQuestion();
    var btn = $('#confirmBtn');
    if (btn) { btn.disabled = !canConfirm(q); }
  }

  function paintConfidence() {
    var badge = $('#confidenceBadge');
    var cur = state.current;
    if (!badge || !cur || !cur.confidence) { return; }
    badge.classList.remove('hidden', 'ok', 'warn');
    if (cur.confidence === 'high') {
      badge.classList.add('ok');
      badge.textContent = 'Confidence: high (simulated)';
    } else if (cur.confidence === 'low') {
      badge.classList.add('warn');
      badge.textContent = 'Confidence: low - check this with the patient';
    } else {
      badge.classList.add('warn');
      badge.textContent = 'Confidence: medium - please check with the patient';
    }
  }

  function wireQuestion(q) {
    var signBtn = $('#signBtn');
    var camera = $('#camera');
    var camStatus = $('#camStatus');

    if (signBtn) {
      signBtn.addEventListener('click', function () {
        if (state.capturing) { stopQuestionSigning(q); }
        else { startQuestionSigning(q); }
      });
    }
    var avatarBtn = $('#avatarBtn');
    if (avatarBtn) {
      avatarBtn.addEventListener('click', function () {
        var on = avatarBtn.getAttribute('aria-pressed') !== 'true';
        avatarBtn.setAttribute('aria-pressed', String(on));
        if (camera) { camera.classList.toggle('thinking', on); }
        announce(on ? 'Simulated signing avatar playing the question.' : 'Signing avatar stopped.');
      });
    }
    var typeBtn = $('#typeBtn');
    if (typeBtn) {
      typeBtn.addEventListener('click', function () {
        state.inputMode = 'type';
        announce('Typing mode.');
        render();
      });
    }
    var useSignBtn = $('#useSignBtn');
    if (useSignBtn) {
      useSignBtn.addEventListener('click', function () {
        state.inputMode = 'asl';
        announce('Signing mode.');
        render();
      });
    }

    var input = $('#answerInput');
    if (input) {
      input.addEventListener('input', function () {
        state.current.text = input.value;
        refreshConfirm();
      });
    }

    var tbYes = $('#tbYes');
    if (tbYes) {
      tbYes.addEventListener('click', function () {
        state.current.teachback = true;
        var tb = $('#teachback');
        if (tb) { tb.hidden = true; }
        announce('Confirmed by patient.');
        refreshConfirm();
      });
    }
    var tbAgain = $('#tbAgain');
    if (tbAgain) {
      tbAgain.addEventListener('click', function () {
        state.current = { text: '', raw: '', confidence: null, teachback: false };
        state.capturing = false;
        announce('Ready to sign again.');
        render();
      });
    }

    $$('.area-chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.hurt.location = btn.getAttribute('data-area');
        $$('.area-chip').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b === btn));
        });
        refreshConfirm();
      });
    });
    $$('.pain-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.hurt.pain = Number(btn.getAttribute('data-pain'));
        $$('.pain-btn').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b === btn));
        });
        refreshConfirm();
      });
    });

    $('#backBtn').addEventListener('click', function () {
      state.step = Math.max(0, state.step - 1);
      if (state.step === 0) { state.currentFor = null; }
      render();
    });
    $('#confirmBtn').addEventListener('click', function () {
      var cur = state.current;
      cur.text = input ? input.value : cur.text;
      state.answers[q.id] = {
        text: cur.text,
        raw: cur.raw,
        confidence: cur.confidence,
        teachback: !!cur.teachback,
        location: q.special === 'pain' ? state.hurt.location : null,
        pain: q.special === 'pain' ? state.hurt.pain : null
      };
      state.step += 1;
      announce('Answer saved. ' + (state.step <= 5 ? 'Question ' + state.step + ' of 5.' : 'Review your summary.'));
      render();
    });
  }

  function setCameraState(mode, message) {
    var camera = $('#camera');
    var camStatus = $('#camStatus');
    if (camera) {
      camera.classList.remove('recording', 'thinking');
      if (mode) { camera.classList.add(mode); }
    }
    if (camStatus) { camStatus.textContent = message; }
  }

  function startQuestionSigning(q) {
    state.capturing = true;
    var signBtn = $('#signBtn');
    if (signBtn) {
      signBtn.textContent = 'Stop signing';
      signBtn.classList.add('recording');
    }
    setCameraState('recording', 'Watching your signing...');
    announce('Camera on. Watching your signing.');
    refreshConfirm();
    Promise.resolve().then(function () { return engine.begin(q.id); }).catch(function (err) {
      state.capturing = false;
      if (signBtn) {
        signBtn.textContent = 'Start signing';
        signBtn.classList.remove('recording');
      }
      setCameraState(null, 'Camera off. Press Start signing to begin.');
      refreshConfirm();
      handleEngineFailure(err);
    });
  }

  function stopQuestionSigning(q) {
    if (!state.capturing) { return; }
    state.capturing = false;
    var signBtn = $('#signBtn');
    if (signBtn) {
      signBtn.disabled = true;
      signBtn.textContent = 'Translating...';
      signBtn.classList.remove('recording');
    }
    setCameraState('thinking', 'Translating with IRIS 5 (' + (engine.kind === 'live' ? 'live' : 'simulated') + ')...');
    announce('Translating your signing.');
    Promise.resolve().then(function () { return engine.end(q.id); }).then(function (res) {
      applyCapture(q, res);
    }).catch(function (err) {
      handleEngineFailure(err);
    }).then(function () {
      if (signBtn) {
        signBtn.disabled = false;
        signBtn.textContent = 'Start signing';
      }
      if (!state.current || !state.current.text) {
        setCameraState(null, 'Camera off. Press Start signing to begin.');
      } else {
        setCameraState(null, 'Transcript ready. Press Start signing to sign again.');
      }
      refreshConfirm();
    });
  }

  function applyCapture(q, res) {
    var cur = state.current;
    cur.text = res.text || '';
    cur.raw = res.raw || '';
    cur.confidence = res.confidence || 'high';
    cur.teachback = false;

    var input = $('#answerInput');
    if (input) { input.value = cur.text; }
    var transcript = $('#transcript');
    if (transcript) {
      transcript.textContent = 'Transcript: ' + cur.text;
      transcript.classList.remove('empty');
    }
    var rawLine = $('#rawLine');
    if (rawLine) {
      if (cur.raw) {
        rawLine.textContent = 'Fingerspelled: ' + cur.raw;
        rawLine.hidden = false;
      } else {
        rawLine.hidden = true;
      }
    }
    if (q.special === 'pain' && res.location && !state.hurt.location) {
      state.hurt.location = res.location;
      $$('.area-chip').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-area') === res.location));
      });
    }
    paintConfidence();

    if (q.highRisk) {
      var tb = $('#teachback');
      var tbText = $('#tbText');
      if (tbText) { tbText.textContent = 'You said: "' + cur.text + '" Is this right?'; }
      if (tb) { tb.hidden = false; }
    }
    announce('Answer captured: ' + cur.text);
    refreshConfirm();
  }

  // ---------------------------------------------------------------------------
  // Render: review and sent
  // ---------------------------------------------------------------------------
  function collectFlags() {
    var labels = { allergies: 'Allergies', medicines: 'Medicines' };
    var flags = [];
    ['allergies', 'medicines'].forEach(function (id) {
      var a = state.answers[id];
      if (a && a.confidence && a.confidence !== 'high') {
        flags.push({ id: id, label: labels[id], confidence: a.confidence });
      }
    });
    return flags;
  }

  function buildSummary() {
    var a = state.answers;
    var name = (a.name && a.name.text) || 'Patient';
    var reason = (a.reason && a.reason.text) || '';
    var hurt = a.hurt || {};
    var allergies = (a.allergies && a.allergies.text) || '';
    var medicines = (a.medicines && a.medicines.text) || '';
    var flags = collectFlags();

    var painLine = '';
    if (hurt.location || hurt.pain !== null && hurt.pain !== undefined) {
      painLine = 'Pain: ' + (hurt.location || 'area not tapped') + ', ' + (hurt.pain !== null && hurt.pain !== undefined ? hurt.pain + ' of 10' : 'scale not tapped') + '.';
    }
    var situation = name + ' presents with: ' + reason + (painLine ? ' ' + painLine : '');
    var background = 'Allergies: ' + allergies + ' Medicines: ' + medicines;
    var assessment = 'Check-in completed in ASL with IRIS 5 (' + engine.kind + '). High-risk answers confirmed with patient teach-back.' +
      (flags.length ? ' ' + flags.length + ' item flagged for nurse confirmation: ' + flags.map(function (f) { return f.label + ' (' + f.confidence + ' confidence)'; }).join(', ') + '.' : ' No confidence flags.');
    var request = 'Triage nurse review. Offer an ASL interpreter for the provider conversation.';

    return {
      patient: { name: name, reason: reason },
      answers: {
        name: a.name ? a.name.text : '',
        reason: reason,
        location: hurt.location || null,
        pain: hurt.pain !== null && hurt.pain !== undefined ? hurt.pain : null,
        allergies: allergies,
        medicines: medicines
      },
      sbar: { situation: situation, background: background, assessment: assessment, request: request },
      flags: flags,
      engine: engine.kind,
      language: 'ase'
    };
  }

  function renderReview() {
    var sum = buildSummary();
    var a = state.answers;
    var rows = [
      ['Name', a.name ? a.name.text : ''],
      ['Reason for visit', a.reason ? a.reason.text : ''],
      ['Where it hurts', a.hurt && a.hurt.location ? a.hurt.location : 'Not tapped'],
      ['Pain now', a.hurt && a.hurt.pain !== null && a.hurt.pain !== undefined ? a.hurt.pain + ' of 10' : 'Not tapped'],
      ['Allergies', a.allergies ? a.allergies.text : ''],
      ['Medicines', a.medicines ? a.medicines.text : '']
    ];
    var listHtml = rows.map(function (r) {
      return '<li><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></li>';
    }).join('');
    var flagsHtml = sum.flags.length
      ? '<div class="badge warn" id="flagCount">' + sum.flags.length + ' confidence flag: ' + esc(sum.flags.map(function (f) { return f.label; }).join(', ')) + '</div>'
      : '<div class="badge ok" id="flagCount">No confidence flags</div>';

    $('#screen').innerHTML =
      '<section class="card" aria-labelledby="reviewTitle">' +
        '<p class="eyebrow">Review before sending</p>' +
        '<h1 id="reviewTitle">Triage handoff summary</h1>' +
        '<p class="hint">Check the answers below. Go back to fix any question before sending.</p>' +
        '<ul class="summary-list" id="summaryList">' + listHtml + '</ul>' +
        '<div class="sbar-grid" id="sbarGrid">' +
          '<div class="sbar-item"><strong>Situation</strong><p>' + esc(sum.sbar.situation) + '</p></div>' +
          '<div class="sbar-item"><strong>Background</strong><p>' + esc(sum.sbar.background) + '</p></div>' +
          '<div class="sbar-item' + (sum.flags.length ? ' flagged' : '') + '"><strong>Assessment</strong><p>' + esc(sum.sbar.assessment) + '</p></div>' +
          '<div class="sbar-item"><strong>Request</strong><p>' + esc(sum.sbar.request) + '</p></div>' +
        '</div>' +
        flagsHtml +
        '<div class="nav-row">' +
          '<button type="button" id="backBtn" class="btn">Back</button>' +
          '<button type="button" id="sendBtn" class="btn primary big">Send to triage nurse</button>' +
        '</div>' +
      '</section>';

    $('#backBtn').addEventListener('click', function () {
      state.step = 5;
      render();
    });
    $('#sendBtn').addEventListener('click', function () {
      sum.sentAt = new Date().toISOString();
      state.sentPayload = sum;
      state.step = 7;
      announce('Summary sent to the triage nurse queue.');
      render();
    });
  }

  function renderSent() {
    var payload = state.sentPayload || buildSummary();
    $('#screen').innerHTML =
      '<section class="card" aria-labelledby="sentTitle">' +
        '<p class="eyebrow">Check-in complete</p>' +
        '<h1 id="sentTitle">Sent to the triage nurse queue</h1>' +
        '<p class="sent-banner" role="status">Summary sent (demo). A triage nurse will review it now.</p>' +
        '<h2>Demo JSON: what a nurse station would receive</h2>' +
        '<pre class="json" id="summaryJson">' + esc(JSON.stringify(payload, null, 2)) + '</pre>' +
        '<div class="nav-row">' +
          '<button type="button" id="gotoTalk" class="btn primary">Open two-way talk</button>' +
          '<button type="button" id="newCheckin" class="btn">Start a new check-in</button>' +
        '</div>' +
      '</section>';

    $('#gotoTalk').addEventListener('click', function () { selectTab('talk'); });
    $('#newCheckin').addEventListener('click', function () { resetCheckin(); render(); });
  }

  function resetCheckin() {
    state.step = 0;
    state.answers = {};
    state.currentFor = null;
    state.current = null;
    state.hurt = { location: null, pain: null };
    state.capturing = false;
    state.sentPayload = null;
    state.inputMode = 'asl';
    var host = $('#engineError');
    if (host) { host.hidden = true; }
  }

  // ---------------------------------------------------------------------------
  // Render dispatcher
  // ---------------------------------------------------------------------------
  function render() {
    updateProgress();
    if (state.step === 0) { renderWelcome(); }
    else if (state.step >= 1 && state.step <= 5) { renderQuestion(); }
    else if (state.step === 6) { renderReview(); }
    else { renderSent(); }
  }

  // ---------------------------------------------------------------------------
  // Two-way talk (static markup in index.html)
  // ---------------------------------------------------------------------------
  function setPatientMessage(msg) {
    var view = $('#patientView');
    view.textContent = msg;
    announce('Message shown to patient: ' + msg);
  }

  function wireTalk() {
    $$('.phrase-chip').forEach(function (btn) {
      btn.addEventListener('click', function () { setPatientMessage(btn.textContent.trim()); });
    });
    $('#showToPatient').addEventListener('click', function () {
      var input = $('#nurseInput');
      var v = input.value.trim();
      if (v) {
        setPatientMessage(v);
        input.value = '';
      } else {
        announce('Type a message first.');
      }
    });
    var avatarPlay = $('#avatarPlay');
    var stage = $('#avatarStage');
    var avatarTimer = null;
    avatarPlay.addEventListener('click', function () {
      var on = avatarPlay.getAttribute('aria-pressed') !== 'true';
      avatarPlay.setAttribute('aria-pressed', String(on));
      stage.classList.toggle('playing', on);
      clearTimeout(avatarTimer);
      announce(on ? 'Playing simulated signing avatar.' : 'Signing avatar stopped.');
      if (on) {
        avatarTimer = setTimeout(function () {
          avatarPlay.setAttribute('aria-pressed', 'false');
          stage.classList.remove('playing');
        }, 2600);
      }
    });

    var replyBtn = $('#replyBtn');
    var replyStatus = $('#replyStatus');
    replyBtn.addEventListener('click', function () {
      if (talk.capturing) {
        talk.capturing = false;
        replyBtn.disabled = true;
        replyBtn.textContent = 'Translating...';
        replyBtn.classList.remove('recording');
        replyStatus.textContent = 'Translating with IRIS 5 (' + (engine.kind === 'live' ? 'live' : 'simulated') + ')...';
        announce('Translating the patient reply.');
        Promise.resolve().then(function () { return engine.end('reply'); }).then(function (res) {
          talk.capturedText = res.text;
          talk.confirmed = false;
          $('#nurseTranscript').textContent = res.text;
          $('#talkConfirm').hidden = true;
          announce('Patient said: ' + res.text);
        }).catch(function (err) {
          handleEngineFailure(err);
        }).then(function () {
          replyBtn.disabled = false;
          replyBtn.textContent = 'Start signing';
          replyStatus.textContent = 'Press start, sign your answer, then press stop.';
        });
      } else {
        talk.capturing = true;
        replyBtn.textContent = 'Stop signing';
        replyBtn.classList.add('recording');
        replyStatus.textContent = 'Watching your signing...';
        announce('Camera on. Watching the patient sign.');
        Promise.resolve().then(function () { return engine.begin('reply'); }).catch(function (err) {
          talk.capturing = false;
          replyBtn.textContent = 'Start signing';
          replyBtn.classList.remove('recording');
          replyStatus.textContent = 'Press start, sign your answer, then press stop.';
          handleEngineFailure(err);
        });
      }
    });

    $('#tbTalkYes').addEventListener('click', function () {
      if (!talk.capturedText) { announce('No patient reply yet.'); return; }
      talk.confirmed = true;
      $('#talkConfirm').hidden = false;
      announce('Confirmed by patient.');
    });
    $('#tbTalkAgain').addEventListener('click', function () {
      talk.capturedText = '';
      talk.confirmed = false;
      $('#nurseTranscript').textContent = 'Nothing yet.';
      $('#talkConfirm').hidden = true;
      announce('Ready for the patient to sign again.');
    });
  }

  // ---------------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------------
  function selectTab(name) {
    var checkin = name === 'checkin';
    var tabCheckin = $('#tabCheckin');
    var tabTalk = $('#tabTalk');
    tabCheckin.setAttribute('aria-selected', String(checkin));
    tabCheckin.tabIndex = checkin ? 0 : -1;
    tabTalk.setAttribute('aria-selected', String(!checkin));
    tabTalk.tabIndex = checkin ? -1 : 0;
    $('#panelCheckin').hidden = !checkin;
    $('#panelTalk').hidden = checkin;
    announce(checkin ? 'Check-in tab' : 'Two-way talk tab');
  }

  function wireTabs() {
    $('#tabCheckin').addEventListener('click', function () { selectTab('checkin'); });
    $('#tabTalk').addEventListener('click', function () { selectTab('talk'); });
    $$('.tabs [role="tab"]').forEach(function (tab) {
      tab.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
          ev.preventDefault();
          var next = tab.id === 'tabCheckin' ? $('#tabTalk') : $('#tabCheckin');
          next.focus();
          selectTab(next.id === 'tabCheckin' ? 'checkin' : 'talk');
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Display settings
  // ---------------------------------------------------------------------------
  function applyFont() {
    document.documentElement.style.fontSize = FONT_SCALES[fontIndex] + 'px';
  }

  function wireSettings() {
    var contrast = $('#contrastToggle');
    contrast.addEventListener('click', function () {
      var on = !document.body.classList.contains('hc');
      document.body.classList.toggle('hc', on);
      contrast.setAttribute('aria-pressed', String(on));
      announce(on ? 'High contrast on.' : 'High contrast off.');
    });
    $('#fontUp').addEventListener('click', function () {
      if (fontIndex < FONT_SCALES.length - 1) {
        fontIndex += 1;
        applyFont();
      }
      announce('Text size ' + Math.round(FONT_SCALES[fontIndex] / FONT_SCALES[0] * 100) + ' percent.');
    });
    $('#fontDown').addEventListener('click', function () {
      if (fontIndex > 0) {
        fontIndex -= 1;
        applyFont();
      }
      announce('Text size ' + Math.round(FONT_SCALES[fontIndex] / FONT_SCALES[0] * 100) + ' percent.');
    });
    $('#resetBtn').addEventListener('click', function () {
      fontIndex = 0;
      applyFont();
      document.body.classList.remove('hc');
      contrast.setAttribute('aria-pressed', 'false');
      resetCheckin();
      engine = CONFIG.mode === 'live' ? new LiveEngine(CONFIG) : new MockEngine();
      setModeBadge();
      selectTab('checkin');
      render();
      announce('Demo reset.');
    });
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  function init() {
    wireTabs();
    wireSettings();
    wireTalk();
    setModeBadge();
    render();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
