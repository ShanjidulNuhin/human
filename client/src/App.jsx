import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Mic,
  MicOff,
  Moon,
  Plus,
  Search,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import Avatar from './components/Avatar.jsx';
import BrowserViewport from './components/BrowserViewport.jsx';

const QUICK_TASKS = [
  'a beautiful tree image',
  'research paper',
  'search latest AI news',
  "Hey, how's your day going?",
  'Add a task: Compare baseline accuracies',
];

const MALE_VOICE_RE = /\b(david|mark|guy|daniel|alex|fred|george|james|ryan|thomas|oliver|male)\b/i;
const FEMALE_VOICE_RE = /\b(zira|aria|jenny|samantha|victoria|karen|susan|hazel|libby|sonia|natasha|female)\b/i;

function detectSpeechLang(text = '') {
  if (/[\u0980-\u09FF]/.test(text)) return 'bn';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/[\u0600-\u06FF]/.test(text)) return 'ar';
  if (/[\u3040-\u30FF]/.test(text)) return 'ja';
  if (/[\uAC00-\uD7AF]/.test(text)) return 'ko';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
  if (/[\u0400-\u04FF]/.test(text)) return 'ru';
  return 'en';
}

function pickVoiceByGender(voices, gender, text = '') {
  if (!voices || voices.length === 0) return null;
  const targetLang = detectSpeechLang(text);
  const langVoices = voices.filter((v) => new RegExp(`^${targetLang}`, 'i').test(v.lang));
  const englishVoices = voices.filter((v) => /^en/i.test(v.lang));
  const pool = langVoices.length > 0 ? langVoices : englishVoices.length > 0 ? englishVoices : voices;
  const matcher = gender === 'male' ? MALE_VOICE_RE : FEMALE_VOICE_RE;
  const match = pool.find((v) => matcher.test(v.name));
  if (match) return match;
  // Fallback: avoid opposite-gender named voice if possible
  const opposite = gender === 'male' ? FEMALE_VOICE_RE : MALE_VOICE_RE;
  return pool.find((v) => !opposite.test(v.name)) || pool[0];
}

function Meter({ label, value, color }) {
  const pct = Math.round((value ?? 0) * 100);
  return (
    <div className="meter-row">
      <div className="meter-label">
        <span>{label}</span>
        <span>{pct}%</span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

export default function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [rightTab, setRightTab] = useState('chat'); // chat | notes | memory | settings
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voices, setVoices] = useState([]);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  const [noteSearch, setNoteSearch] = useState('');
  const [researchTopic, setResearchTopic] = useState('');
  const [copiedNoteId, setCopiedNoteId] = useState(null);
  const [showNewNote, setShowNewNote] = useState(false);
  const [newNoteForm, setNewNoteForm] = useState({ title: '', body: '' });
  const [lightbox, setLightbox] = useState(null); // { images: [...], index: number } | null
  const [deleteConfirmChatId, setDeleteConfirmChatId] = useState(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const touchStartXRef = useRef(null);

  const [brainForm, setBrainForm] = useState({
    provider: 'heuristic',
    model: '',
    apiKey: '',
    ollamaUrl: 'http://localhost:11434',
  });

  const chatEndRef = useRef(null);
  const chatListRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const lastSeenMsgIdRef = useRef(null);
  const lastSpokenIdRef = useRef(null);
  const recognitionRef = useRef(null);

  // Fetch initial state + connect WebSocket stream
  useEffect(() => {
    fetch('/api/state')
      .then((r) => r.json())
      .then((data) => {
        setSnapshot(data);
        if (data?.brain) {
          setBrainForm((prev) => ({
            ...prev,
            provider: data.brain.provider,
            model: data.brain.model || '',
            ollamaUrl: data.brain.ollamaUrl || 'http://localhost:11434',
          }));
        }
      })
      .catch(() => {});

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'snapshot') {
          setSnapshot(msg.payload);
        } else if (msg.type === 'browser') {
          setSnapshot((prev) => (prev ? { ...prev, browser: msg.payload } : prev));
        } else if (msg.type === 'thought') {
          setSnapshot((prev) =>
            prev ? { ...prev, thoughts: [msg.payload, ...(prev.thoughts || [])].slice(0, 25) } : prev
          );
        } else if (msg.type === 'chat') {
          setSnapshot((prev) => {
            if (!prev) return prev;
            const exists = prev.chat.some((c) => c.id === msg.payload.id);
            if (exists) return prev;
            return { ...prev, chat: [...prev.chat, msg.payload].slice(-40) };
          });
        }
      } catch {
        // ignore malformed packets
      }
    };
    return () => ws.close();
  }, []);

  const openLightboxFromGallery = (images, index) => {
    if (!Array.isArray(images) || images.length === 0) return;
    setLightbox({ images, index });
  };

  const dockFrontImages = async () => {
    await fetch('/api/images/dock', { method: 'POST' });
  };

  const openLightboxFromBrowser = (img) => {
    const browserImgs = (snapshot?.browser?.pageData?.searchResults || [])
      .filter((r) => r.imageUrl)
      .map((r) => ({
        url: r.fullImageUrl || r.imageUrl,
        thumbUrl: r.imageUrl,
        title: r.title,
        source: r.source,
        width: r.width,
        height: r.height,
        hd: r.hd,
      }));
    if (browserImgs.length > 0) {
      const idx = browserImgs.findIndex((b) => b.url === img.url);
      setLightbox({ images: browserImgs, index: idx >= 0 ? idx : 0 });
    } else {
      setLightbox({ images: [img], index: 0 });
    }
  };

  const prevLightboxImage = () => {
    setLightbox((prev) => {
      if (!prev || prev.images.length <= 1) return prev;
      return { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length };
    });
  };

  const nextLightboxImage = () => {
    setLightbox((prev) => {
      if (!prev || prev.images.length <= 1) return prev;
      return { ...prev, index: (prev.index + 1) % prev.images.length };
    });
  };

  // Load available browser TTS voices + Esc/Arrow keys listener for big-screen image lightbox
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setLightbox(null);
        setDeleteConfirmChatId(null);
      } else if (e.key === 'ArrowLeft') prevLightboxImage();
      else if (e.key === 'ArrowRight') nextLightboxImage();
    };
    window.addEventListener('keydown', onKeyDown);

    if (!('speechSynthesis' in window)) {
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    const loadVoices = () => setVoices(window.speechSynthesis.getVoices());
    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
    };
  }, []);

  const speakText = (text, genderOverride) => {
    if (!('speechSynthesis' in window) || !text) return;
    const gender = genderOverride || snapshot?.human?.personality?.voiceGender || 'female';
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const selectedVoice = pickVoiceByGender(voices, gender, text);
    if (selectedVoice) {
      utter.voice = selectedVoice;
      utter.lang = selectedVoice.lang;
    }
    utter.pitch = gender === 'male' ? 0.85 : 1.12;
    utter.rate = snapshot?.human?.drives?.energy < 0.35 ? 0.9 : 1.03;
    utter.onstart = () => setSpeaking(true);
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(utter);
  };

  const handleChatScroll = () => {
    const el = chatListRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 80;
  };

  // Scroll chat to bottom ONLY when a new message arrives and user is near bottom (or sent it),
  // and speak new human messages if voice enabled
  useEffect(() => {
    const chat = snapshot?.chat || [];
    const last = chat[chat.length - 1];
    if (!last) return;

    if (last.id !== lastSeenMsgIdRef.current) {
      lastSeenMsgIdRef.current = last.id;
      if (last.sender === 'user' || isNearBottomRef.current) {
        const el = chatListRef.current;
        if (el) {
          requestAnimationFrame(() => {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          });
        }
      }
    }

    if (
      voiceEnabled &&
      last.sender === 'human' &&
      last.id !== lastSpokenIdRef.current
    ) {
      lastSpokenIdRef.current = last.id;
      speakText(last.text);
    }
  }, [snapshot?.chat, voiceEnabled, voices]);

  const sendMessage = async (textOverride) => {
    const msg = (textOverride ?? inputText).trim();
    if (!msg || sending) return;
    setSending(true);
    if (!textOverride) setInputText('');
    try {
      await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg }),
      });
    } finally {
      setSending(false);
    }
  };

  const toggleMic = () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript;
      if (transcript) sendMessage(transcript);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const changeVoiceGender = async (gender) => {
    await fetch('/api/voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voiceGender: gender }),
    });
    setVoiceEnabled(true);
    const name = snapshot?.human?.personality?.name || 'Saide';
    speakText(`Hi, I'm ${name}. Switched to ${gender} voice.`, gender);
  };

  const triggerSim = async (payload) => {
    await fetch('/api/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  };

  const updateTrait = async (key, val) => {
    await fetch('/api/personality', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: Number(val) }),
    });
  };

  const saveBrainSettings = async (e) => {
    e.preventDefault();
    await fetch('/api/brain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(brainForm),
    });
  };

  const handleBrowserDirectClick = async (elementId) => {
    await fetch('/api/browser/click', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ elementId }),
    });
  };

  const createNewChat = async () => {
    lastSeenMsgIdRef.current = null;
    await fetch('/api/chats', { method: 'POST' });
    setRightTab('chat');
  };

  const selectChatSession = async (chatId) => {
    if (!chatId || chatId === snapshot?.activeChatId) return;
    lastSeenMsgIdRef.current = null;
    isNearBottomRef.current = true;
    await fetch(`/api/chats/${encodeURIComponent(chatId)}/select`, { method: 'POST' });
  };

  const confirmDeleteChat = async () => {
    if (!deleteConfirmChatId) return;
    const targetId = deleteConfirmChatId;
    setDeleteConfirmChatId(null);
    lastSeenMsgIdRef.current = null;
    isNearBottomRef.current = true;
    await fetch(`/api/chats/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
  };

  const copyToClipboard = async (text, id) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNoteId(id);
      setTimeout(() => setCopiedNoteId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard fallback ignored if blocked
    }
  };

  const downloadNotesMarkdown = (notesList) => {
    const md = notesList
      .map(
        (n) =>
          `# ${n.title}\n_${n.author || 'Saide'} · ${new Date(n.updatedAt).toLocaleString()}_\n\n${n.body}\n`
      )
      .join('\n---\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'saide-notes.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  const makeSafeImageName = (title, idx) => {
    const clean = String(title || `image-${idx + 1}`)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 60);
    return clean || `image-${idx + 1}`;
  };

  const downloadSingleImage = (img, idx = 0) => {
    const targetUrl = img?.url || img?.thumbUrl;
    if (!targetUrl) return;
    const baseName = makeSafeImageName(img?.title, idx);
    const a = document.createElement('a');
    if (targetUrl.startsWith('data:image/')) {
      a.href = targetUrl;
      const extMatch = targetUrl.match(/^data:image\/([a-z0-9]+)/i);
      const ext = extMatch ? (extMatch[1] === 'svg+xml' ? 'svg' : extMatch[1]) : 'png';
      a.download = `${baseName}.${ext}`;
    } else {
      a.href = `/api/image/download?url=${encodeURIComponent(targetUrl)}&filename=${encodeURIComponent(baseName)}`;
      a.download = baseName;
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const downloadAllImages = async (images, zipName = 'saide-images') => {
    if (!Array.isArray(images) || images.length === 0 || downloadingAll) return;
    if (images.length === 1) {
      downloadSingleImage(images[0], 0);
      return;
    }
    setDownloadingAll(true);
    try {
      const res = await fetch('/api/images/download-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images, zipName }),
      });
      if (!res.ok) throw new Error('ZIP download failed');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${zipName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } catch {
      // Fallback: trigger individual downloads sequentially if ZIP failed
      images.forEach((img, idx) => {
        setTimeout(() => downloadSingleImage(img, idx), idx * 180);
      });
    } finally {
      setDownloadingAll(false);
    }
  };

  const createNote = async (e) => {
    e.preventDefault();
    if (!newNoteForm.title.trim() && !newNoteForm.body.trim()) return;
    await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newNoteForm),
    });
    setNewNoteForm({ title: '', body: '' });
    setShowNewNote(false);
  };

  const deleteNote = async (id) => {
    await fetch(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  };

  const startResearch = async (e) => {
    e.preventDefault();
    const topic = researchTopic.trim();
    if (!topic) return;
    setResearchTopic('');
    setRightTab('chat');
    await fetch('/api/research', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic }),
    });
  };

  const notes = snapshot?.browser?.pageData?.notes || [];
  const filteredNotes = notes.filter((n) => {
    if (!noteSearch.trim()) return true;
    const q = noteSearch.toLowerCase();
    return (n.title || '').toLowerCase().includes(q) || (n.body || '').toLowerCase().includes(q);
  });

  const human = snapshot?.human;
  const personality = human?.personality || {};
  const drives = human?.drives || {};
  const emotions = human?.emotions || {};
  const modifiers = human?.modifiers || {};
  const showFrontImages =
    Array.isArray(snapshot?.frontImages) &&
    snapshot.frontImages.length > 0 &&
    human?.activity !== 'typing' &&
    human?.activity !== 'moving_mouse';
  const hasDockedImages =
    Array.isArray(snapshot?.dockedImages) && snapshot.dockedImages.length > 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-dot" />
          <h1>ViewLike Human</h1>
          <span>Autonomous Digital Human Control Center</span>
        </div>

        <div className="topbar-controls">
          <button
            className={`pill-btn ${human?.proactiveEnabled ? 'active' : ''}`}
            onClick={() => triggerSim({ proactiveEnabled: !human?.proactiveEnabled })}
            title="Allow autonomous curiosity & check-ins when idle"
          >
            <Sparkles size={14} />
            Proactive: {human?.proactiveEnabled ? 'ON' : 'OFF'}
          </button>

          <button
            className={`pill-btn ${voiceEnabled ? 'active' : ''}`}
            onClick={() => setVoiceEnabled((v) => !v)}
          >
            {voiceEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
            Voice {voiceEnabled ? 'ON' : 'OFF'}
          </button>

          <div
            style={{
              display: 'inline-flex',
              border: '1px solid var(--border)',
              borderRadius: 8,
              overflow: 'hidden',
            }}
            title="Switch Saide's voice between Female and Male"
          >
            <button
              className={`pill-btn ${personality.voiceGender !== 'male' ? 'active' : ''}`}
              style={{ border: 'none', borderRadius: 0 }}
              onClick={() => changeVoiceGender('female')}
            >
              Female
            </button>
            <button
              className={`pill-btn ${personality.voiceGender === 'male' ? 'active' : ''}`}
              style={{ border: 'none', borderRadius: 0 }}
              onClick={() => changeVoiceGender('male')}
            >
              Male
            </button>
          </div>

          <button className="pill-btn danger" onClick={() => triggerSim({ action: 'stop' })}>
            <Square size={13} /> Stop Action
          </button>
        </div>
      </header>

      <div className="main-grid">
        {/* LEFT COLUMN: Avatar, Biological Drives, Personality */}
        <div className="col">
          <div className="card">
            <div className="avatar-box">
              <Avatar
                mood={emotions.mood}
                activity={human?.activity}
                cursor={snapshot?.browser?.cursor}
                speaking={speaking}
                voiceGender={personality.voiceGender}
              />
              <div className="avatar-meta">
                <h2>{personality.name || 'Saide'}</h2>
                <span className="mood-badge">{emotions.mood || 'calm'}</span>
                <div className="activity-line">
                  State: <strong>{human?.activity?.replace('_', ' ') || 'idle'}</strong>
                </div>
              </div>
            </div>
            {human?.currentTask && (
              <div
                style={{
                  marginTop: 10,
                  padding: '6px 9px',
                  borderRadius: 8,
                  background: 'rgba(99, 102, 241, 0.14)',
                  fontSize: 12,
                  color: '#c7d2fe',
                }}
              >
                Goal: {human.currentTask}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <span>Biological & Emotional Drives</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Clock size={12} /> {human?.time?.formatted || '--:--'}
              </span>
            </div>

            <Meter label="Energy" value={drives.energy} color="#10b981" />
            <Meter label="Focus" value={drives.focus} color="#6366f1" />
            <Meter label="Boredom" value={drives.boredom} color="#f59e0b" />
            <Meter label="Stress" value={drives.stress} color="#ef4444" />

            <div className="sim-actions">
              <button className="pill-btn" onClick={() => triggerSim({ action: 'energize' })}>
                <Zap size={12} /> Coffee
              </button>
              <button className="pill-btn" onClick={() => triggerSim({ action: 'drain' })}>
                <Moon size={12} /> Tire
              </button>
              <button className="pill-btn" onClick={() => triggerSim({ action: 'rest' })}>
                <Activity size={12} /> Rest
              </button>
            </div>

            <div className="mini-stats">
              <div>
                <strong>{modifiers.effectiveWpm || 58}</strong>
                WPM
              </div>
              <div>
                <strong>{((modifiers.typoRate || 0.02) * 100).toFixed(1)}%</strong>
                Typo Rate
              </div>
              <div>
                <strong>{modifiers.readingWpm || 220}</strong>
                Read WPM
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <span>Personality (OCEAN)</span>
              <span>{human?.time?.phase?.replace('_', ' ')}</span>
            </div>
            {[
              ['openness', 'Openness (Curiosity)'],
              ['conscientiousness', 'Conscientiousness'],
              ['extraversion', 'Extraversion'],
              ['agreeableness', 'Agreeableness'],
              ['neuroticism', 'Neuroticism (Sensitivity)'],
            ].map(([key, label]) => (
              <div className="slider-row" key={key}>
                <label>
                  <span>{label}</span>
                  <span>{Math.round((personality[key] ?? 0.5) * 100)}%</span>
                </label>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={personality[key] ?? 0.5}
                  onChange={(e) => updateTrait(key, e.target.value)}
                />
              </div>
            ))}

            <div className="slider-row" style={{ marginTop: 4 }}>
              <label>
                <span>Circadian Time Offset</span>
                <span>{human?.simulatedHourOffset || 0}h</span>
              </label>
              <input
                type="range"
                min="-12"
                max="12"
                step="1"
                value={human?.simulatedHourOffset || 0}
                onChange={(e) => triggerSim({ hourOffset: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>

        {/* CENTER COLUMN: Live Browser Viewport (with Front Image Pop) & Under-Screen Row */}
        <div className="col center-col">
          <div className="card center-viewport-card" style={{ padding: 10 }}>
            <div className="card-header sticky-center-head" style={{ marginBottom: 6 }}>
              <span>Live Autonomous Browser Viewport</span>
              <span style={{ color: '#22d3ee' }}>Google Scholar · OpenAlex · Semantic Scholar · arXiv</span>
            </div>
            <form
              onSubmit={startResearch}
              className="research-bar sticky-center-head"
            >
              <input
                value={researchTopic}
                onChange={(e) => setResearchTopic(e.target.value)}
                placeholder="Type any research topic (e.g. brain tumor detection CNN, RAG hallucination)..."
                className="note-search-input"
                style={{ padding: '7px 11px' }}
              />
              <button type="submit" className="pill-btn active">
                <Search size={13} /> Research Papers
              </button>
            </form>

            <div className={`viewport-stage ${showFrontImages ? 'has-front-images' : ''}`}>
              <BrowserViewport
                browser={snapshot?.browser}
                activity={human?.activity}
                onDirectClick={handleBrowserDirectClick}
                onImageClick={openLightboxFromBrowser}
              />

              {/* Front Image Pop Showcase (appears right in front after searching/typing/moving mouse) */}
              {showFrontImages && (
                  <div className="front-image-pop">
                    <div className="front-image-pop-head">
                      <span>
                        HD Images ({snapshot.frontImages.length}) — Click image for Big Screen
                      </span>
                      <div className="front-image-head-actions">
                        <button
                          type="button"
                          className="pill-btn"
                          style={{ padding: '4px 9px', fontSize: 11 }}
                          disabled={downloadingAll}
                          onClick={() => downloadAllImages(snapshot.frontImages, 'saide-hd-images')}
                          title={
                            snapshot.frontImages.length > 1
                              ? 'Download all front images as ZIP'
                              : 'Download image'
                          }
                        >
                          <Download size={12} />
                          {downloadingAll
                            ? 'Zipping...'
                            : snapshot.frontImages.length > 1
                              ? 'Download All'
                              : 'Download'}
                        </button>
                        <button
                          type="button"
                          className="pill-btn"
                          style={{ padding: '4px 9px', fontSize: 11 }}
                          onClick={dockFrontImages}
                        >
                          Move Under Left
                        </button>
                      </div>
                    </div>
                    <div
                      className={`front-image-grid ${
                        snapshot.frontImages.length === 1 ? 'single' : 'multi'
                      }`}
                    >
                      {snapshot.frontImages.map((img, idx) => (
                        <div key={`front-img-${idx}`} className="front-image-card">
                          <button
                            type="button"
                            className="front-image-trigger"
                            onClick={() => openLightboxFromGallery(snapshot.frontImages, idx)}
                            title="Click to view in big screen"
                          >
                            <img
                              src={img.thumbUrl || img.url}
                              alt={img.title || 'Image'}
                              className="front-image-el"
                            />
                          </button>
                          <div className="front-image-footer">
                            <span className="front-image-caption" title={img.title || 'Image'}>
                              {idx + 1}. {img.title || `Image ${idx + 1}`}
                            </span>
                            <button
                              type="button"
                              className="image-dl-btn"
                              onClick={() => downloadSingleImage(img, idx)}
                              title="Download this image"
                              aria-label={`Download ${img.title || `Image ${idx + 1}`}`}
                            >
                              <Download size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </div>

          {/* Exact under the screen: Left = Previous Images shelf, Right = Inner Monologue */}
          <div className={`under-screen-row ${hasDockedImages ? 'has-docked' : ''}`}>
            {Array.isArray(snapshot?.dockedImages) && snapshot.dockedImages.length > 0 && (
              <div className="card docked-images-card">
                <div className="card-header" style={{ marginBottom: 6 }}>
                  <span>Previous Images ({snapshot.dockedImages.length})</span>
                  <button
                    type="button"
                    className="pill-btn"
                    style={{ padding: '2px 7px', fontSize: 10 }}
                    disabled={downloadingAll}
                    onClick={() => downloadAllImages(snapshot.dockedImages, 'saide-previous-images')}
                    title="Download all previous images"
                  >
                    <Download size={11} />
                    {snapshot.dockedImages.length > 1 ? 'All' : 'Save'}
                  </button>
                </div>
                <div className="docked-images-grid">
                  {snapshot.dockedImages.map((img, idx) => (
                    <div key={`dock-img-${idx}`} className="docked-image-item">
                      <button
                        type="button"
                        className="docked-image-btn"
                        onClick={() => openLightboxFromGallery(snapshot.dockedImages, idx)}
                        title={img.title || 'Click to view in big screen'}
                      >
                        <img
                          src={img.thumbUrl || img.url}
                          alt={img.title || 'Previous image'}
                          className="docked-image-thumb"
                        />
                      </button>
                      <div className="docked-image-footer">
                        <span className="docked-image-caption" title={img.title || `Previous image ${idx + 1}`}>
                          {idx + 1}. {img.title || `Image ${idx + 1}`}
                        </span>
                        <button
                          type="button"
                          className="image-dl-btn"
                          onClick={() => downloadSingleImage(img, idx)}
                          title="Download this image"
                          aria-label={`Download ${img.title || `Previous image ${idx + 1}`}`}
                        >
                          <Download size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card monologue-card">
              <div className="card-header">
                <span>Inner Monologue & Thought Stream</span>
                <Brain size={14} />
              </div>
              <div className="scroll-y">
                {(snapshot?.thoughts || []).map((th) => (
                  <div className="thought-item" key={th.id}>
                    <div className="thought-meta">
                      <span style={{ textTransform: 'uppercase', color: '#818cf8' }}>{th.category}</span>
                      <span>
                        {th.mood} · {new Date(th.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                    <div>{th.text}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Chat, Memory Inspector, Brain Settings */}
        <div className="col right-col">
          <div className="card right-col-card" style={{ flex: 1 }}>
            <div className="tab-strip">
              <button
                className={`tab-chip ${rightTab === 'chat' ? 'active' : ''}`}
                onClick={() => setRightTab('chat')}
              >
                Chat
              </button>
              <button
                className={`tab-chip ${rightTab === 'notes' ? 'active' : ''}`}
                onClick={() => setRightTab('notes')}
              >
                <FileText size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Notes ({notes.length})
              </button>
              <button
                className={`tab-chip ${rightTab === 'memory' ? 'active' : ''}`}
                onClick={() => setRightTab('memory')}
              >
                Memory ({(snapshot?.memories?.episodic?.length || 0) + (snapshot?.memories?.semantic?.length || 0)})
              </button>
              <button
                className={`tab-chip ${rightTab === 'settings' ? 'active' : ''}`}
                onClick={() => setRightTab('settings')}
              >
                <Settings size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Brain
              </button>
            </div>

            {rightTab === 'chat' && (
              <>
                <div className="chat-session-bar">
                  <select
                    className="chat-select"
                    value={snapshot?.activeChatId || ''}
                    onChange={(e) => selectChatSession(e.target.value)}
                    title="Switch between conversations"
                  >
                    {(snapshot?.chats || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} ({c.messageCount})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={createNewChat}
                    title="Start a new chat (keeps previous chats & memories)"
                  >
                    <Plus size={13} /> New Chat
                  </button>
                  <button
                    type="button"
                    className="pill-btn danger"
                    onClick={() => setDeleteConfirmChatId(snapshot?.activeChatId || (snapshot?.chats?.[0]?.id ?? null))}
                    title="Delete current chat, its notes, and its memories"
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                </div>

                <div className="chat-list" ref={chatListRef} onScroll={handleChatScroll}>
                  {(snapshot?.chat || []).map((m) => (
                    <div key={m.id} className={`chat-bubble ${m.sender}`}>
                      <div>{m.text}</div>
                    </div>
                  ))}
                  <div ref={chatEndRef} />
                </div>

                {snapshot?.researchDialog?.step === 'confirm_help' ? (
                  <div className="quick-prompts" style={{ alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#a5f3fc', fontWeight: 600, marginRight: 4 }}>
                      Research help?
                    </span>
                    <button
                      className="quick-chip"
                      style={{ borderColor: '#10b981', color: '#6ee7b7', fontWeight: 700 }}
                      onClick={() => sendMessage('yes')}
                    >
                      Yes
                    </button>
                    <button
                      className="quick-chip"
                      style={{ borderColor: '#ef4444', color: '#fca5a5', fontWeight: 700 }}
                      onClick={() => sendMessage('no')}
                    >
                      No
                    </button>
                  </div>
                ) : snapshot?.pendingResearch ? (
                  <div className="quick-prompts" style={{ alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#a5f3fc', fontWeight: 600, marginRight: 4 }}>
                      Papers (1-10):
                    </span>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                      <button
                        key={num}
                        className="quick-chip"
                        style={{ borderColor: '#6366f1', color: '#e0e7ff', fontWeight: 700 }}
                        onClick={() => sendMessage(String(num))}
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="quick-prompts">
                    {QUICK_TASKS.map((q) => (
                      <button key={q} className="quick-chip" onClick={() => sendMessage(q)}>
                        {q}
                      </button>
                    ))}
                  </div>
                )}

                <form
                  className="chat-input-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendMessage();
                  }}
                >
                  <input
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    placeholder={
                      snapshot?.researchDialog?.step === 'confirm_help'
                        ? 'Type Yes or No...'
                        : snapshot?.researchDialog?.step === 'awaiting_topic'
                        ? 'Enter your research topic...'
                        : snapshot?.pendingResearch
                        ? 'Enter number of papers (1 - 10)...'
                        : 'Talk, search Google, or say "research paper"...'
                    }
                  />
                  <button
                    type="button"
                    className={`pill-btn ${listening ? 'active' : ''}`}
                    onClick={toggleMic}
                    title="Voice input (Web Speech API)"
                  >
                    {listening ? <Mic size={15} /> : <MicOff size={15} />}
                  </button>
                  <button type="submit" className="pill-btn active" disabled={sending}>
                    <Send size={15} />
                  </button>
                </form>
              </>
            )}

            {rightTab === 'notes' && (
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <input
                    value={noteSearch}
                    onChange={(e) => setNoteSearch(e.target.value)}
                    placeholder="Search notes..."
                    className="note-search-input"
                  />
                  <button
                    className="pill-btn"
                    onClick={() => setShowNewNote((v) => !v)}
                    title="Add your own note"
                  >
                    <Plus size={13} /> New
                  </button>
                  <button
                    className="pill-btn"
                    onClick={() =>
                      copyToClipboard(
                        filteredNotes.map((n) => `${n.title}\n${n.body}`).join('\n\n---\n\n'),
                        'ALL'
                      )
                    }
                    title="Copy all visible notes"
                  >
                    {copiedNoteId === 'ALL' ? <Check size={13} /> : <Copy size={13} />}
                    {copiedNoteId === 'ALL' ? 'Copied' : 'Copy All'}
                  </button>
                  <button
                    className="pill-btn"
                    onClick={() => downloadNotesMarkdown(filteredNotes)}
                    title="Download all notes as Markdown"
                  >
                    <Download size={13} /> .md
                  </button>
                </div>

                {showNewNote && (
                  <form className="new-note-form" onSubmit={createNote}>
                    <input
                      value={newNoteForm.title}
                      onChange={(e) => setNewNoteForm({ ...newNoteForm, title: e.target.value })}
                      placeholder="Note title..."
                    />
                    <textarea
                      rows={3}
                      value={newNoteForm.body}
                      onChange={(e) => setNewNoteForm({ ...newNoteForm, body: e.target.value })}
                      placeholder="Write your note..."
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button type="button" className="pill-btn" onClick={() => setShowNewNote(false)}>
                        Cancel
                      </button>
                      <button type="submit" className="pill-btn active">
                        Save Note
                      </button>
                    </div>
                  </form>
                )}

                <div className="scroll-y" style={{ flex: 1 }}>
                  {filteredNotes.length === 0 && (
                    <div style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', padding: 20 }}>
                      No notes yet. Ask Saide to research something or click "+ New"!
                    </div>
                  )}
                  {filteredNotes.map((n) => (
                    <div className="note-card" key={n.id}>
                      <div className="note-card-head">
                        <div>
                          <div className="note-card-title">
                            {n.paperMeta?.url ? (
                              <a
                                href={n.paperMeta.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="note-paper-link"
                              >
                                {n.title} <ExternalLink size={11} style={{ verticalAlign: 'middle' }} />
                              </a>
                            ) : (
                              n.title
                            )}
                          </div>
                          <div className="note-card-meta">
                            <span>{n.author || 'Saide'}</span>
                            {n.paperMeta?.source ? <span> · {n.paperMeta.source}</span> : null}
                            {n.paperMeta?.year ? <span> ({n.paperMeta.year})</span> : null}
                            <span> · {new Date(n.updatedAt).toLocaleString()}</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            className={`pill-btn ${copiedNoteId === n.id ? 'active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: 11 }}
                            onClick={() => copyToClipboard(`${n.title}\n\n${n.body}`, n.id)}
                            title="Copy note to clipboard"
                          >
                            {copiedNoteId === n.id ? <Check size={12} /> : <Copy size={12} />}
                            {copiedNoteId === n.id ? 'Copied!' : 'Copy'}
                          </button>
                          <button
                            className="pill-btn"
                            style={{ padding: '4px 8px', fontSize: 11 }}
                            onClick={() => {
                              setInputText(`Use this note ("${n.title}"): ${n.body}`);
                              setRightTab('chat');
                            }}
                            title="Use this note in chat"
                          >
                            Use
                          </button>
                          <button
                            className="pill-btn danger"
                            style={{ padding: '4px 7px' }}
                            onClick={() => deleteNote(n.id)}
                            title="Delete note"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      {n.paperMeta ? (
                        <div className="research-fields">
                          <div className="research-field-row">
                            <span className="rf-label">Dataset Used</span>
                            <span className="rf-val">{n.paperMeta.datasetUsed}</span>
                          </div>
                          <div className="research-field-row">
                            <span className="rf-label">Accuracy / Metrics</span>
                            <span className="rf-val">{n.paperMeta.accuracy}</span>
                          </div>
                          <div className="research-field-row">
                            <span className="rf-label">Methodology</span>
                            <span className="rf-val">{n.paperMeta.methodology}</span>
                          </div>
                          <div className="research-field-row">
                            <span className="rf-label">Research Gap</span>
                            <span className="rf-val">{n.paperMeta.researchGap}</span>
                          </div>
                          {n.paperMeta.keyFindings && (
                            <div className="research-field-row">
                              <span className="rf-label">Key Findings</span>
                              <span className="rf-val">{n.paperMeta.keyFindings}</span>
                            </div>
                          )}
                          <div className="research-links-row">
                            {n.paperMeta.url && (
                              <a href={n.paperMeta.url} target="_blank" rel="noopener noreferrer" className="rf-link">
                                Open Paper Site ↗
                              </a>
                            )}
                            {n.paperMeta.scholarUrl && (
                              <a href={n.paperMeta.scholarUrl} target="_blank" rel="noopener noreferrer" className="rf-link">
                                Google Scholar ↗
                              </a>
                            )}
                            {n.paperMeta.pdfUrl && (
                              <a href={n.paperMeta.pdfUrl} target="_blank" rel="noopener noreferrer" className="rf-link">
                                PDF ↗
                              </a>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="note-card-body">{n.body}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {rightTab === 'memory' && (
              <div className="scroll-y" style={{ flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong style={{ fontSize: 12, color: '#a5f3fc' }}>Learned Facts (Semantic)</strong>
                  <button className="pill-btn danger" onClick={() => triggerSim({ action: 'clear_memories' })}>
                    Reset Memory
                  </button>
                </div>
                {(snapshot?.memories?.semantic || []).map((s) => (
                  <div className="mem-item" key={s.id}>
                    <div style={{ fontSize: 10, color: '#22d3ee', textTransform: 'uppercase' }}>{s.key}</div>
                    <div>{s.value}</div>
                  </div>
                ))}

                <strong style={{ fontSize: 12, color: '#c7d2fe', display: 'block', margin: '10px 0 8px' }}>
                  Recent Experiences (Episodic)
                </strong>
                {(snapshot?.memories?.episodic || []).map((ep) => (
                  <div className="mem-item" key={ep.id}>
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>
                      {ep.type} · mood: {ep.mood}
                    </div>
                    <div>{ep.summary}</div>
                  </div>
                ))}
              </div>
            )}

            {rightTab === 'settings' && (
              <form className="settings-group scroll-y" onSubmit={saveBrainSettings}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#a5f3fc' }}>
                  <Cpu size={14} />
                  <span>Active: {snapshot?.brain?.provider} ({snapshot?.brain?.model})</span>
                </div>

                <label>
                  AI Provider
                  <select
                    value={brainForm.provider}
                    onChange={(e) => setBrainForm({ ...brainForm, provider: e.target.value })}
                  >
                    <option value="heuristic">Built-in Offline Human Brain (Default)</option>
                    <option value="gemini">Google Gemini API</option>
                    <option value="openai">OpenAI API</option>
                    <option value="ollama">Local Ollama</option>
                  </select>
                </label>

                <label>
                  Model Name (optional override)
                  <input
                    value={brainForm.model}
                    onChange={(e) => setBrainForm({ ...brainForm, model: e.target.value })}
                    placeholder="e.g. gemini-2.5-flash, gpt-4o-mini, llama3.2"
                  />
                </label>

                {(brainForm.provider === 'gemini' || brainForm.provider === 'openai') && (
                  <label>
                    API Key (stored in server RAM only)
                    <input
                      type="password"
                      value={brainForm.apiKey}
                      onChange={(e) => setBrainForm({ ...brainForm, apiKey: e.target.value })}
                      placeholder="Paste API key..."
                    />
                  </label>
                )}

                {brainForm.provider === 'ollama' && (
                  <label>
                    Ollama URL
                    <input
                      value={brainForm.ollamaUrl}
                      onChange={(e) => setBrainForm({ ...brainForm, ollamaUrl: e.target.value })}
                    />
                  </label>
                )}

                <button type="submit" className="pill-btn active" style={{ justifyContent: 'center', padding: 9 }}>
                  Apply AI Brain Config
                </button>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Big Screen Image Lightbox Modal with Transparent Side Arrows & Arrow Key Swiping */}
      {lightbox && lightbox.images[lightbox.index] && (() => {
        const activeImg = lightbox.images[lightbox.index];
        const total = lightbox.images.length;
        return (
          <div className="lightbox-overlay" onClick={() => setLightbox(null)}>
            <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
              <div className="lightbox-header">
                <div>
                  <strong>{activeImg.title || 'Image Preview'}</strong>
                  {total > 1 && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: '#cbd5e1', fontWeight: 600 }}>
                      ({lightbox.index + 1} / {total})
                    </span>
                  )}
                  {activeImg.width > 0 && activeImg.height > 0 && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: '#22d3ee', fontWeight: 700 }}>
                      {activeImg.width}×{activeImg.height} {activeImg.hd ? 'HD' : ''}
                    </span>
                  )}
                  {activeImg.source && (
                    <span style={{ marginLeft: 8, fontSize: 12, color: '#94a3b8' }}>
                      · {activeImg.source}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => downloadSingleImage(activeImg, lightbox.index)}
                    aria-label="Download current image"
                  >
                    <Download size={14} /> Download
                  </button>
                  {total > 1 && (
                    <button
                      type="button"
                      className="pill-btn"
                      disabled={downloadingAll}
                      onClick={() => downloadAllImages(lightbox.images, 'saide-gallery')}
                      aria-label="Download all images"
                    >
                      <Download size={14} /> {downloadingAll ? 'Zipping...' : `Download All (${total})`}
                    </button>
                  )}
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => setLightbox(null)}
                    aria-label="Close big screen image"
                  >
                    <X size={15} /> Close
                  </button>
                </div>
              </div>

              <div
                className="lightbox-stage"
                onTouchStart={(e) => {
                  touchStartXRef.current = e.touches?.[0]?.clientX ?? null;
                }}
                onTouchEnd={(e) => {
                  const startX = touchStartXRef.current;
                  const endX = e.changedTouches?.[0]?.clientX;
                  touchStartXRef.current = null;
                  if (startX == null || endX == null) return;
                  const diff = endX - startX;
                  if (diff > 40) prevLightboxImage();
                  else if (diff < -40) nextLightboxImage();
                }}
              >
                <button
                  type="button"
                  className={`lightbox-arrow left ${total <= 1 ? 'single' : ''}`}
                  onClick={prevLightboxImage}
                  aria-label="Previous photo"
                  title="Previous photo (Left Arrow)"
                >
                  <ChevronLeft size={38} strokeWidth={2.2} />
                </button>

                <img
                  src={activeImg.url || activeImg.thumbUrl}
                  alt={activeImg.title || 'Full view'}
                  className="lightbox-img"
                />

                <button
                  type="button"
                  className={`lightbox-arrow right ${total <= 1 ? 'single' : ''}`}
                  onClick={nextLightboxImage}
                  aria-label="Next photo"
                  title="Next photo (Right Arrow)"
                >
                  <ChevronRight size={38} strokeWidth={2.2} />
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Delete Chat Confirmation Warning Modal */}
      {deleteConfirmChatId && (
        <div className="lightbox-overlay" onClick={() => setDeleteConfirmChatId(null)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-title">Delete Conversation</div>
            <p className="confirm-text">
              If delete this chat all memories will delete forever. Are you sure want to delete the conversation?
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="pill-btn"
                onClick={() => setDeleteConfirmChatId(null)}
              >
                No
              </button>
              <button
                type="button"
                className="pill-btn danger"
                style={{ background: 'rgba(239, 68, 68, 0.2)', fontWeight: 700 }}
                onClick={confirmDeleteChat}
              >
                Yes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
