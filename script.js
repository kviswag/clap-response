/**
 * ══════════════════════════════════════════════════════════════════
 *  CLAPBOT — script.js
 *  Features:
 *    1. Clap Detection via Web Audio API
 *    2. Grok (xAI) Chatbot Integration with fallback responses
 *    3. Smart Command System linking chat → site features
 * ══════════════════════════════════════════════════════════════════
 */

/* ═══════════════════════════════════════════════════════
   SECTION 1 — STATE & CONFIGURATION
═══════════════════════════════════════════════════════ */

const STATE = {
  // Clap detection
  isListening:      false,
  audioContext:     null,
  analyser:         null,
  micStream:        null,
  animFrameId:      null,

  // Clap parameters
  sensitivity:      75,            // 0-100; higher = triggers easier
  cooldownMs:       2000,          // ms between allowed clap events
  lastClapTime:     0,             // timestamp of last clap
  clapCount:        0,
  cooldownTimer:    null,

  // Noise floor estimation (calibrated during first ~500ms of listening)
  noiseFloor:       0,
  noiseReadings:    [],
  noiseCalibrated:  false,

  // YouTube URL
  youtubeUrl:       'https://www.youtube.com/watch?v=dQw4w9WgXcQ',

  // Chatbot
  grokApiKey:       '',
  chatHistory:      [],            // {role, content} pairs for multi-turn context
  isBotTyping:      false,
};

/* ═══════════════════════════════════════════════════════
   SECTION 2 — DOM REFERENCES
═══════════════════════════════════════════════════════ */

const DOM = {
  // Clap panel
  startBtn:         document.getElementById('startBtn'),
  stopBtn:          document.getElementById('stopBtn'),
  sensitivitySlider:document.getElementById('sensitivitySlider'),
  sensitivityVal:   document.getElementById('sensitivityVal'),
  youtubeUrl:       document.getElementById('youtubeUrl'),
  testUrlBtn:       document.getElementById('testUrlBtn'),
  clapAlert:        document.getElementById('clapAlert'),
  clapCount:        document.getElementById('clapCount'),
  cooldownDisplay:  document.getElementById('cooldownDisplay'),
  dbDisplay:        document.getElementById('dbDisplay'),
  canvas:           document.getElementById('waveformCanvas'),
  volBar:           document.getElementById('volBar'),
  pulseRing:        document.getElementById('pulseRing'),
  pulseRing2:       document.getElementById('pulseRing2'),
  pulseRing3:       document.getElementById('pulseRing3'),

  // Header status
  micStatusDot:     document.getElementById('micStatusDot'),
  micStatusLabel:   document.getElementById('micStatusLabel'),

  // Chat
  chatFab:          document.getElementById('chatFab'),
  chatWindow:       document.getElementById('chatWindow'),
  chatMessages:     document.getElementById('chatMessages'),
  chatInput:        document.getElementById('chatInput'),
  sendBtn:          document.getElementById('sendBtn'),
  typingIndicator:  document.getElementById('typingIndicator'),
  closeChatBtn:     document.getElementById('closeChatBtn'),
  clearChatBtn:     document.getElementById('clearChatBtn'),
  fabIcon:          document.getElementById('fabIcon'),
  fabBadge:         document.getElementById('fabBadge'),
  chatSubtitle:     document.getElementById('chatSubtitle'),

  // Info panel
  apiKeyInput:      document.getElementById('apiKeyInput'),
  saveApiKey:       document.getElementById('saveApiKey'),
};

// Canvas 2D context for waveform drawing
const ctx2d = DOM.canvas.getContext('2d');


/* ═══════════════════════════════════════════════════════
   SECTION 3 — GROK API INTEGRATION
   Replace endpoint/headers here when you get a real key.
═══════════════════════════════════════════════════════ */

/**
 * sendToGrok — Sends a message to the xAI Grok API.
 *
 * To use a real key:
 *   1. Set STATE.grokApiKey (via the API key input in the UI)
 *   2. The function builds the correct auth header automatically.
 *
 * API docs: https://docs.x.ai/api
 *
 * @param {string} userMessage — The latest user message
 * @param {Array}  history     — Prior [{role, content}] turns for context
 * @returns {string}           — The assistant's reply text
 */
async function sendToGrok(userMessage, history = []) {
  const GROK_ENDPOINT = 'https://api.x.ai/v1/chat/completions';
  const MODEL         = 'grok-beta';               // swap model here if needed

  const systemPrompt = `You are ClapBot, a smart embedded AI assistant that controls
a clap-detection web app. You can detect claps via microphone and open YouTube videos.
Available commands you can execute: start listening, stop listening, open youtube,
change video to [url], set sensitivity [1-100], clap count.
When the user asks you to perform a command, start your reply with [CMD:<command>]
so the app can parse and execute it. Example: [CMD:start listening] Activating mic now!
Be concise and helpful. Keep responses under 3 sentences unless asked for detail.`;

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-10),                          // last 10 turns for context window
    { role: 'user', content: userMessage },
  ];

  const response = await fetch(GROK_ENDPOINT, {
    method:  'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': `Bearer ${STATE.grokApiKey}`,
    },
    body: JSON.stringify({
      model:       MODEL,
      max_tokens:  512,
      messages,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.error?.message || `HTTP ${response.status}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || '(empty response)';
}


/* ═══════════════════════════════════════════════════════
   SECTION 4 — FALLBACK CHATBOT RESPONSES
   Used when no API key is provided or the API call fails.
═══════════════════════════════════════════════════════ */

const FALLBACK_RESPONSES = {
  greetings: [
    "Hey! I'm ClapBot. Try saying 'start listening' to activate the mic.",
    "Hello! I can control the clap detector. What would you like to do?",
    "Hi there! Ready to detect some claps or open YouTube?"
  ],
  listening: [
    "[CMD:start listening] Starting the microphone now!",
    "[CMD:start listening] Mic activated — clap away!",
  ],
  stop: [
    "[CMD:stop listening] Stopping the microphone.",
    "[CMD:stop listening] Mic deactivated.",
  ],
  youtube: [
    "[CMD:open youtube] Opening the YouTube video now!",
    "[CMD:open youtube] Launching YouTube in a new tab!",
  ],
  sensitivity: null, // handled dynamically
  stats: null,       // handled dynamically
  default: [
    "I'm not sure I understood that. Try: 'start listening', 'stop listening', 'open youtube', or 'set sensitivity 80'.",
    "Hmm, I didn't catch that command. You can say things like 'start listening' or 'change video to [url]'.",
    "I can help with mic control and YouTube. What would you like to do?",
  ]
};

/**
 * getFallbackResponse — Returns a rule-based response when Grok is unavailable.
 * Also parses natural-language commands to [CMD:...] prefixes.
 */
function getFallbackResponse(message) {
  const lower = message.toLowerCase().trim();

  // Greeting detection
  if (/^(hi|hello|hey|yo|sup|greetings|howdy)/i.test(lower)) {
    return pick(FALLBACK_RESPONSES.greetings);
  }

  // "start listening" command
  if (lower.includes('start') && (lower.includes('listen') || lower.includes('mic'))) {
    return pick(FALLBACK_RESPONSES.listening);
  }

  // "stop listening" command
  if (lower.includes('stop') && (lower.includes('listen') || lower.includes('mic'))) {
    return pick(FALLBACK_RESPONSES.stop);
  }

  // "open youtube" command
  if (lower.includes('open') && lower.includes('youtube')) {
    return pick(FALLBACK_RESPONSES.youtube);
  }

  // "change video to [url]" — extract URL
  const videoMatch = lower.match(/change\s+video\s+to\s+(https?:\/\/\S+)/);
  if (videoMatch) {
    return `[CMD:change video to ${videoMatch[1]}] Video URL updated!`;
  }

  // "set sensitivity [number]"
  const sensMatch = lower.match(/s(?:et|ensitivity)\s+(\d+)/);
  if (sensMatch) {
    const val = Math.min(100, Math.max(1, parseInt(sensMatch[1])));
    return `[CMD:set sensitivity ${val}] Sensitivity set to ${val}.`;
  }

  // "clap count" / stats
  if (lower.includes('clap') && (lower.includes('count') || lower.includes('how many') || lower.includes('stat'))) {
    return `[CMD:clap count] You've had ${STATE.clapCount} clap(s) detected this session. ${STATE.isListening ? 'Mic is active.' : 'Mic is off.'}`;
  }

  // "status" / "what are you doing"
  if (lower.includes('status') || lower.includes('what') && lower.includes('doing')) {
    return `Mic is ${STATE.isListening ? '🟢 active' : '🔴 offline'}. Claps detected: ${STATE.clapCount}. Target: ${STATE.youtubeUrl.slice(0, 40)}...`;
  }

  return pick(FALLBACK_RESPONSES.default);
}

/** Picks a random element from an array */
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}


/* ═══════════════════════════════════════════════════════
   SECTION 5 — COMMAND EXECUTOR
   Parses [CMD:...] tokens from bot replies and runs them.
═══════════════════════════════════════════════════════ */

/**
 * executeCommand — Reads any [CMD:...] prefix in a bot reply
 * and maps it to real site functionality.
 *
 * @param {string} reply — Raw bot reply possibly containing [CMD:...]
 * @returns {string}     — Reply with the [CMD:...] tag stripped out
 */
function executeCommand(reply) {
  const cmdMatch = reply.match(/\[CMD:([^\]]+)\]/i);
  if (!cmdMatch) return reply;                      // no command found

  const command = cmdMatch[1].toLowerCase().trim();
  const cleanReply = reply.replace(/\[CMD:[^\]]+\]\s*/i, '').trim();

  // Route the command
  if (command === 'start listening') {
    startListening();
  } else if (command === 'stop listening') {
    stopListening();
  } else if (command === 'open youtube') {
    openYouTube();
  } else if (command.startsWith('change video to ')) {
    const newUrl = command.replace('change video to ', '').trim();
    if (newUrl.startsWith('http')) {
      STATE.youtubeUrl = newUrl;
      DOM.youtubeUrl.value = newUrl;
    }
  } else if (command.startsWith('set sensitivity ')) {
    const val = parseInt(command.replace('set sensitivity ', '').trim());
    if (!isNaN(val)) {
      STATE.sensitivity = Math.min(100, Math.max(1, val));
      DOM.sensitivitySlider.value = STATE.sensitivity;
      updateSliderDisplay();
    }
  } else if (command === 'clap count') {
    // just informational — no side-effect needed
  }

  return cleanReply;
}


/* ═══════════════════════════════════════════════════════
   SECTION 6 — CHAT UI
═══════════════════════════════════════════════════════ */

/** Appends a message bubble to the chat window */
function appendMessage(text, sender = 'bot', isCommand = false) {
  const msgEl = document.createElement('div');
  msgEl.classList.add('msg', sender);
  if (isCommand) msgEl.classList.add('cmd-response');

  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  msgEl.innerHTML = `
    <div class="msg-bubble">${escapeHtml(text)}</div>
    <div class="msg-time">${time}</div>
  `;

  DOM.chatMessages.appendChild(msgEl);
  scrollToBottom();
}

function scrollToBottom() {
  DOM.chatMessages.scrollTop = DOM.chatMessages.scrollHeight;
}

function setTyping(show) {
  STATE.isBotTyping = show;
  DOM.typingIndicator.style.display = show ? 'flex' : 'none';
  if (show) scrollToBottom();
}

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

/** Main handler — processes a user message through Grok or fallback */
async function handleUserMessage(message) {
  if (!message.trim() || STATE.isBotTyping) return;

  appendMessage(message, 'user');
  DOM.chatInput.value = '';
  setTyping(true);

  // Update history for multi-turn context
  STATE.chatHistory.push({ role: 'user', content: message });

  let reply;
  let isCmd = false;

  try {
    if (STATE.grokApiKey && STATE.grokApiKey !== 'YOUR_GROK_API_KEY') {
      // ── Real Grok API call ──
      reply = await sendToGrok(message, STATE.chatHistory);
    } else {
      // ── Fallback logic ──
      await sleep(600 + Math.random() * 600);       // simulate latency
      reply = getFallbackResponse(message);
      DOM.chatSubtitle.textContent = 'Built-in fallback · No API key set';
    }

    // Parse and execute any embedded command
    const cmdPresent = /\[CMD:/i.test(reply);
    reply = executeCommand(reply);
    isCmd = cmdPresent;

    STATE.chatHistory.push({ role: 'assistant', content: reply });

  } catch (err) {
    console.warn('[ClapBot] API error, falling back:', err.message);
    reply = `⚠ API error: ${err.message}. Switching to fallback.`;
    STATE.grokApiKey = '';                          // disable broken key
    DOM.chatSubtitle.textContent = 'Fallback mode · Check API key';
  }

  setTyping(false);
  appendMessage(reply, 'bot', isCmd);
}

/** Inject welcome message on load */
function sendWelcomeMessage() {
  setTimeout(() => {
    appendMessage(
      "Hey! I'm ClapBot 👋 I can detect claps and open YouTube. " +
      "Try 'start listening' or click the quick actions below.",
      'bot'
    );
  }, 400);
}


/* ═══════════════════════════════════════════════════════
   SECTION 7 — CLAP DETECTION (Web Audio API)
═══════════════════════════════════════════════════════ */

/**
 * startListening — Requests microphone, sets up AudioContext,
 * and starts the analysis loop.
 */
async function startListening() {
  if (STATE.isListening) return;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    STATE.micStream  = stream;
    STATE.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source       = STATE.audioContext.createMediaStreamSource(stream);

    // AnalyserNode: processes audio into frequency/time-domain data
    STATE.analyser = STATE.audioContext.createAnalyser();
    STATE.analyser.fftSize         = 1024;          // buffer size; higher = more detail
    STATE.analyser.smoothingTimeConstant = 0.3;     // 0=raw, 1=very smooth

    source.connect(STATE.analyser);

    STATE.isListening = true;
    STATE.noiseReadings   = [];
    STATE.noiseCalibrated = false;

    updateMicStatus(true);
    DOM.startBtn.disabled = true;
    DOM.stopBtn.disabled  = false;

    // Start drawing loop
    drawLoop();

  } catch (err) {
    console.error('[ClapBot] Mic access denied:', err);
    appendMessage('⚠ Microphone access was denied. Please allow mic access and try again.', 'bot');
  }
}

/** stopListening — Tears down AudioContext and mic stream */
function stopListening() {
  if (!STATE.isListening) return;

  cancelAnimationFrame(STATE.animFrameId);

  if (STATE.micStream) {
    STATE.micStream.getTracks().forEach(t => t.stop());
    STATE.micStream = null;
  }
  if (STATE.audioContext) {
    STATE.audioContext.close();
    STATE.audioContext = null;
  }

  STATE.analyser        = null;
  STATE.isListening     = false;
  STATE.noiseCalibrated = false;

  updateMicStatus(false);
  DOM.startBtn.disabled = false;
  DOM.stopBtn.disabled  = true;

  // Clear canvas
  ctx2d.clearRect(0, 0, DOM.canvas.width, DOM.canvas.height);
  DOM.volBar.style.width = '0%';
  DOM.dbDisplay.textContent = '—';
}

/**
 * drawLoop — Called every animation frame.
 * Reads time-domain audio data, draws waveform, and checks for claps.
 */
function drawLoop() {
  STATE.animFrameId = requestAnimationFrame(drawLoop);

  const bufferLength = STATE.analyser.fftSize;
  const dataArray    = new Uint8Array(bufferLength);
  STATE.analyser.getByteTimeDomainData(dataArray);   // 0-255, centre=128

  // ── Calculate amplitude (RMS) ──
  let sumSquares = 0;
  for (let i = 0; i < bufferLength; i++) {
    const sample = (dataArray[i] - 128) / 128;       // normalize to -1..1
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / bufferLength);  // 0..1

  // Convert to approximate dB (floor at -60)
  const db = Math.max(-60, 20 * Math.log10(rms + 1e-9));

  DOM.dbDisplay.textContent = db > -60 ? db.toFixed(1) : '—';
  DOM.volBar.style.width = `${Math.min(100, (rms * 8) * 100)}%`;

  // ── Noise Floor Calibration (first ~500ms) ──
  if (!STATE.noiseCalibrated) {
    STATE.noiseReadings.push(rms);
    if (STATE.noiseReadings.length >= 30) {           // ~30 frames ≈ 500ms
      STATE.noiseFloor  = STATE.noiseReadings.reduce((a,b) => a+b, 0) / STATE.noiseReadings.length;
      STATE.noiseCalibrated = true;
    }
  }

  // ── Clap Detection ──
  /**
   * A "clap" is detected when:
   *  1. Noise floor has been calibrated.
   *  2. Current RMS is significantly above the noise floor.
   *  3. The sensitivity-adjusted threshold is crossed.
   *  4. We're not in the cooldown window.
   */
  if (STATE.noiseCalibrated) {
    // Threshold scales inversely with sensitivity (high sens = lower threshold)
    const threshold   = 0.35 * (1 - STATE.sensitivity / 110);
    const noiseMargin = STATE.noiseFloor * 5;          // must be 5× noise floor
    const aboveNoise  = rms > noiseMargin;
    const aboveThresh = rms > threshold;
    const notCooldown = (Date.now() - STATE.lastClapTime) > STATE.cooldownMs;

    if (aboveNoise && aboveThresh && notCooldown) {
      triggerClapEvent();
    }
  }

  // ── Draw Waveform ──
  drawWaveform(dataArray, rms);
}

/**
 * drawWaveform — Renders the oscilloscope-style waveform on the canvas.
 * @param {Uint8Array} data — Raw time-domain audio samples (0-255)
 * @param {number}     rms  — Current RMS amplitude
 */
function drawWaveform(data, rms) {
  const W = DOM.canvas.width;
  const H = DOM.canvas.height;

  ctx2d.clearRect(0, 0, W, H);

  // Background grid lines
  ctx2d.strokeStyle = 'rgba(0, 229, 255, 0.06)';
  ctx2d.lineWidth   = 1;
  for (let y = 0; y <= H; y += H / 4) {
    ctx2d.beginPath();
    ctx2d.moveTo(0, y);
    ctx2d.lineTo(W, y);
    ctx2d.stroke();
  }

  // Waveform line — colour shifts with amplitude
  const intensity = Math.min(1, rms * 10);
  const r = Math.round(0   + intensity * 255);
  const g = Math.round(229 - intensity * 60);
  const b = Math.round(255 - intensity * 100);

  ctx2d.beginPath();
  ctx2d.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.9)`;
  ctx2d.lineWidth   = 1.5;
  ctx2d.shadowBlur  = 6;
  ctx2d.shadowColor = `rgba(${r}, ${g}, ${b}, 0.5)`;

  const sliceWidth = W / data.length;
  let x = 0;

  for (let i = 0; i < data.length; i++) {
    const v = data[i] / 128;
    const y = (v * H) / 2;

    if (i === 0) ctx2d.moveTo(x, y);
    else         ctx2d.lineTo(x, y);

    x += sliceWidth;
  }

  ctx2d.lineTo(W, H / 2);
  ctx2d.stroke();
  ctx2d.shadowBlur = 0;
}

/** triggerClapEvent — Called when a valid clap is detected */
function triggerClapEvent() {
  STATE.lastClapTime = Date.now();
  STATE.clapCount++;
  DOM.clapCount.textContent = STATE.clapCount;

  // Flash clap alert
  showClapAlert();

  // Burst pulse rings
  burstPulse();

  // Open YouTube
  openYouTube();

  // Show cooldown countdown
  startCooldownDisplay();
}

/** openYouTube — Opens the target YouTube URL in a new tab */
function openYouTube() {
  window.open(STATE.youtubeUrl, '_blank', 'noopener,noreferrer');
}

/** showClapAlert — Shows the green notification banner */
function showClapAlert() {
  DOM.clapAlert.classList.add('visible');
  setTimeout(() => DOM.clapAlert.classList.remove('visible'), 2200);
}

/** burstPulse — Triggers expanding ring animation on clap */
function burstPulse() {
  [DOM.pulseRing, DOM.pulseRing2, DOM.pulseRing3].forEach((ring, i) => {
    setTimeout(() => {
      ring.classList.remove('clap-pulse');
      void ring.offsetWidth;                          // reflow to restart animation
      ring.classList.add('clap-pulse');
    }, i * 80);
  });
}

/** startCooldownDisplay — Shows live countdown in the cooldown stat box */
function startCooldownDisplay() {
  clearInterval(STATE.cooldownTimer);
  let remaining = STATE.cooldownMs / 1000;
  DOM.cooldownDisplay.textContent = remaining.toFixed(1) + 's';

  STATE.cooldownTimer = setInterval(() => {
    remaining -= 0.1;
    if (remaining <= 0) {
      clearInterval(STATE.cooldownTimer);
      DOM.cooldownDisplay.textContent = '—';
    } else {
      DOM.cooldownDisplay.textContent = remaining.toFixed(1) + 's';
    }
  }, 100);
}

/** updateMicStatus — Updates header status indicator */
function updateMicStatus(active) {
  DOM.micStatusDot.classList.toggle('active', active);
  DOM.micStatusLabel.textContent = active ? 'MIC ACTIVE' : 'MIC OFFLINE';
}


/* ═══════════════════════════════════════════════════════
   SECTION 8 — EVENT LISTENERS
═══════════════════════════════════════════════════════ */

// ── Clap Panel Controls ──
DOM.startBtn.addEventListener('click', startListening);
DOM.stopBtn.addEventListener('click',  stopListening);

DOM.sensitivitySlider.addEventListener('input', () => {
  STATE.sensitivity = parseInt(DOM.sensitivitySlider.value);
  DOM.sensitivityVal.textContent = STATE.sensitivity;
  updateSliderDisplay();
});

DOM.youtubeUrl.addEventListener('change', () => {
  STATE.youtubeUrl = DOM.youtubeUrl.value.trim() || STATE.youtubeUrl;
});

DOM.testUrlBtn.addEventListener('click', () => openYouTube());

// ── API Key ──
DOM.saveApiKey.addEventListener('click', () => {
  const key = DOM.apiKeyInput.value.trim();
  if (key) {
    STATE.grokApiKey = key;
    DOM.chatSubtitle.textContent = 'Powered by Grok · xAI';
    appendMessage('✅ API key saved! I\'ll now use Grok for responses.', 'bot');
  } else {
    STATE.grokApiKey = '';
    appendMessage('ℹ API key cleared. Using built-in fallback responses.', 'bot');
  }
});

// ── Chatbot FAB Toggle ──
DOM.chatFab.addEventListener('click', () => {
  const isOpen = DOM.chatWindow.classList.toggle('open');
  DOM.chatFab.classList.toggle('open', isOpen);
  DOM.fabBadge.style.display = 'none';              // clear notification on open
  if (isOpen) {
    setTimeout(() => DOM.chatInput.focus(), 300);
  }
});

DOM.closeChatBtn.addEventListener('click', () => {
  DOM.chatWindow.classList.remove('open');
  DOM.chatFab.classList.remove('open');
});

DOM.clearChatBtn.addEventListener('click', () => {
  DOM.chatMessages.innerHTML = '';
  STATE.chatHistory = [];
  sendWelcomeMessage();
});

// ── Chat Send ──
DOM.sendBtn.addEventListener('click', () => {
  handleUserMessage(DOM.chatInput.value.trim());
});

DOM.chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    handleUserMessage(DOM.chatInput.value.trim());
  }
});

// ── Quick Action Buttons ──
document.querySelectorAll('.quick-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    handleUserMessage(btn.dataset.msg);
    if (!DOM.chatWindow.classList.contains('open')) {
      DOM.chatWindow.classList.add('open');
      DOM.chatFab.classList.add('open');
    }
  });
});


/* ═══════════════════════════════════════════════════════
   SECTION 9 — UTILITIES & INITIALISATION
═══════════════════════════════════════════════════════ */

/** sleep — Promise-based delay */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** updateSliderDisplay — Keeps CSS gradient in sync with slider value */
function updateSliderDisplay() {
  const pct = ((STATE.sensitivity - 10) / (100 - 10)) * 100;
  DOM.sensitivitySlider.style.setProperty('--pct', `${pct}%`);
  DOM.sensitivityVal.textContent = STATE.sensitivity;
}

/** init — Runs once on page load */
function init() {
  // Read saved YouTube URL
  STATE.youtubeUrl = DOM.youtubeUrl.value.trim();

  // Sync slider
  updateSliderDisplay();

  // Welcome chat message
  sendWelcomeMessage();

  // Flash FAB badge after 3s to draw attention
  setTimeout(() => {
    if (!DOM.chatWindow.classList.contains('open')) {
      DOM.fabBadge.style.display = 'flex';
    }
  }, 3000);

  // Draw idle waveform placeholder
  drawIdleCanvas();
}

/** drawIdleCanvas — Shows a flat dashed centre line when mic is off */
function drawIdleCanvas() {
  const W = DOM.canvas.width;
  const H = DOM.canvas.height;
  ctx2d.clearRect(0, 0, W, H);

  ctx2d.beginPath();
  ctx2d.setLineDash([6, 8]);
  ctx2d.strokeStyle = 'rgba(0, 229, 255, 0.2)';
  ctx2d.lineWidth   = 1.5;
  ctx2d.moveTo(0, H / 2);
  ctx2d.lineTo(W, H / 2);
  ctx2d.stroke();
  ctx2d.setLineDash([]);
}

// Boot!
init();
