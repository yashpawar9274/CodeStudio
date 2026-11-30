import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { loader } from '@monaco-editor/react';
import AdminPanel from './AdminPanel.jsx';
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Code2, Columns2,
  Expand, FileCode2, FileText, KeyRound, LockKeyhole, LogIn, Maximize2,
  Play, RotateCcw, Terminal, X, ZoomIn, ZoomOut
} from 'lucide-react';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
loader.config({ paths: { vs: '/monaco/vs' } });

const STORAGE_KEY = 'codestudio.workspace.v1';
const initialCode = {
  html: '<main class="card">\n  <span class="eyebrow">YOUR NEXT IDEA STARTS HERE</span>\n  <h1>Hello, world<span>.</span></h1>\n  <p>Write some code. See what happens.</p>\n  <button id="action">Try it out <span aria-hidden="true">→</span></button>\n</main>',
  css: '* {\n  box-sizing: border-box;\n}\n\nbody {\n  min-height: 100vh;\n  margin: 0;\n  display: grid;\n  place-items: center;\n  color: #e5e7eb;\n  background: #10131b;\n  font-family: Inter, system-ui, sans-serif;\n}\n\n.card {\n  width: min(460px, calc(100% - 40px));\n  padding: 48px;\n  border: 1px solid #293142;\n  border-radius: 20px;\n  background: linear-gradient(145deg, #1d2330, #151922);\n  box-shadow: 0 24px 80px #0005;\n}\n\n.eyebrow { color: #55b4ff; font: 600 10px monospace; letter-spacing: .14em; }\nh1 { margin: 22px 0 8px; font-size: 42px; letter-spacing: -.06em; }\nh1 span { color: #55b4ff; }\np { color: #9ba6b7; font-size: 14px; }\nbutton { margin-top: 24px; padding: 11px 15px; color: white; border: 0; border-radius: 8px; background: #007acc; cursor: pointer; }',
  javascript: "document.querySelector('#action').addEventListener('click', () => {\n  console.log('Nice! Your JavaScript is running.');\n  document.querySelector('h1').innerHTML = 'You built <span>this.</span>';\n});\n\nconsole.log('Preview ready ✨');"
};
const tabs = [
  { id: 'html', title: 'index.html', language: 'html', icon: 'html' },
  { id: 'css', title: 'styles.css', language: 'css', icon: 'css' },
  { id: 'javascript', title: 'script.js', language: 'javascript', icon: 'js' }
];

function readWorkspace() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === 'object') {
      return {
        code: Object.fromEntries(tabs.map(({ id }) => [id, typeof saved.code?.[id] === 'string' ? saved.code[id] : initialCode[id]])),
        activeTab: tabs.some(({ id }) => id === saved.activeTab) ? saved.activeTab : 'html'
      };
    }
  } catch (error) {
    console.warn('Could not restore the saved workspace.', error);
  }
  return { code: initialCode, activeTab: 'html' };
}

function printable(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function LoginModal({ onClose, onSuccess, subjects }) {
  const [subject, setSubject] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const subjectRef = useRef(null);

  useEffect(() => subjectRef.current?.focus(), []);

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, password })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to sign in.');
      onSuccess(body.subject);
    } catch (loginError) {
      setError(loginError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="login-modal" role="dialog" aria-modal="true" aria-labelledby="login-title">
        <button className="icon-button modal-close" type="button" onClick={onClose} aria-label="Close login">
          <X size={17} />
        </button>
        <div className="modal-icon"><LockKeyhole size={20} /></div>
        <div className="eyebrow">SUBJECT ACCESS</div>
        <h2 id="login-title">Welcome back</h2>
        <p className="modal-description">Enter the name and password for the journal you want to open.</p>
        <form onSubmit={submit}>
          <label htmlFor="subject">Subject name</label>
          <input ref={subjectRef} id="subject" list="login-subjects" autoComplete="username" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="e.g. SDN" required />
          <datalist id="login-subjects">{subjects.map((item) => <option value={item.name} key={item.id} />)}</datalist>
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required />
          <div className="form-error" aria-live="polite">{error}</div>
          <div className="modal-actions">
            <button type="button" className="button button-quiet" onClick={onClose}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <LogIn size={15} /></button>
          </div>
        </form>
        <div className="modal-footnote"><LockKeyhole size={12} /> Each subject has separate sign-in credentials.</div>
      </section>
    </div>
  );
}

function AdminLoginModal({ onClose, onSuccess }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to sign in as administrator.');
      onSuccess();
    } catch (loginError) {
      setError(loginError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="login-modal" role="dialog" aria-modal="true" aria-labelledby="admin-login-title">
        <button className="icon-button modal-close" type="button" onClick={onClose} aria-label="Close admin login"><X size={17} /></button>
        <div className="modal-icon"><KeyRound size={20} /></div>
        <div className="eyebrow">ADMIN ACCESS</div>
        <h2 id="admin-login-title">Administrator sign in</h2>
        <p className="modal-description">Authenticate to manage subject accounts and private PDF journals.</p>
        <form onSubmit={submit}>
          <label htmlFor="admin-username">Admin username</label>
          <input id="admin-username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Administrator username" required />
          <label htmlFor="admin-password">Admin password</label>
          <input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Administrator password" required />
          <div className="form-error" aria-live="polite">{error}</div>
          <div className="modal-actions"><button type="button" className="button button-quiet" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <LogIn size={15} /></button></div>
        </form>
        <div className="modal-footnote"><LockKeyhole size={12} /> Administrator credentials are checked by the server.</div>
      </section>
    </div>
  );
}

function JournalViewer({ subject, onBack, onLogout }) {
  const canvasRef = useRef(null);
  const renderTask = useRef(null);
  const pdfRef = useRef(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const viewerRef = useRef(null);
  const [viewerWidth, setViewerWidth] = useState(0);

  useEffect(() => {
    let active = true;
    let loadingTask;
    async function loadPdf() {
      try {
        if (!subject?.hasPdf) {
          setError('This subject does not have a PDF journal yet. Ask an administrator to upload one.');
          setBusy(false);
          return;
        }
        const response = await fetch(`/api/subjects/${encodeURIComponent(subject.id)}/pdf`, { credentials: 'same-origin' });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || 'Unable to load the journal.');
        }
        const data = await response.arrayBuffer();
        if (!active) return;
        loadingTask = pdfjs.getDocument({ data });
        const pdf = await loadingTask.promise;
        if (!active) {
          await pdf.destroy();
          return;
        }
        pdfRef.current = pdf;
        setPages(pdf.numPages);
        setBusy(false);
      } catch (loadError) {
        if (active) {
          setError(loadError.message);
          setBusy(false);
        }
      }
    }
    loadPdf();
    return () => {
      active = false;
      renderTask.current?.cancel();
      loadingTask?.destroy();
      pdfRef.current?.destroy();
      pdfRef.current = null;
    };
  }, [subject]);

  useEffect(() => {
    let active = true;
    async function drawPage() {
      if (!pdfRef.current || !canvasRef.current) return;
      renderTask.current?.cancel();
      try {
        const pdfPage = await pdfRef.current.getPage(page);
        if (!active) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const containerWidth = viewerWidth || viewerRef.current?.clientWidth || baseViewport.width;
        const fitScale = Math.min((containerWidth - 64) / baseViewport.width, 1.5);
        const viewport = pdfPage.getViewport({ scale: fitScale * zoom });
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        const pixelRatio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * pixelRatio);
        canvas.height = Math.floor(viewport.height * pixelRatio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        const transform = pixelRatio !== 1 ? [pixelRatio, 0, 0, pixelRatio, 0, 0] : null;
        renderTask.current = pdfPage.render({ canvasContext: context, viewport, transform });
        await renderTask.current.promise;
      } catch (renderError) {
        if (renderError?.name !== 'RenderingCancelledException' && active) setError('This page could not be rendered.');
      }
    }
    drawPage();
    return () => { active = false; };
  }, [page, zoom, pages, viewerWidth]);

  useEffect(() => {
    function updateFullscreen() { setFullscreen(document.fullscreenElement === viewerRef.current); }
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  useEffect(() => {
    if (!viewerRef.current) return undefined;
    const observer = new ResizeObserver(([entry]) => setViewerWidth(entry.contentRect.width));
    observer.observe(viewerRef.current);
    return () => observer.disconnect();
  }, []);

  async function toggleFullscreen() {
    if (!viewerRef.current) return;
    if (document.fullscreenElement) await document.exitFullscreen();
    else await viewerRef.current.requestFullscreen();
  }

  return (
    <main className="journal-screen">
      <div className="journal-heading">
        <div className="journal-title-wrap">
          <button className="button button-quiet back-button" onClick={onBack}><ChevronLeft size={16} /> Back to editor</button>
          <div className="journal-title"><div className="pdf-badge"><FileText size={17} /></div><div><h1>{subject?.title || subject?.name || 'Subject journal'}</h1><p>{subject?.name?.toUpperCase() || 'JOURNAL'} <span className="title-divider">/</span> Private document</p></div></div>
        </div>
        <button className="button button-quiet logout-button" onClick={onLogout}>Sign out</button>
      </div>
      <section className={`pdf-viewer ${fullscreen ? 'is-fullscreen' : ''}`} ref={viewerRef}>
        <div className="pdf-toolbar">
          <div className="pdf-file-label"><FileText size={14} /><span>{subject?.pdfFilename || `${subject?.id || 'subject'}-journal.pdf`}</span></div>
          <div className="pdf-controls">
            <button className="icon-button" disabled={page <= 1} aria-label="Previous page" onClick={() => setPage((current) => Math.max(1, current - 1))}><ChevronLeft size={17} /></button>
            <span className="page-counter"><b>{page}</b><span>/</span>{pages || '—'}</span>
            <button className="icon-button" disabled={page >= pages} aria-label="Next page" onClick={() => setPage((current) => Math.min(pages, current + 1))}><ChevronRight size={17} /></button>
            <span className="toolbar-divider" />
            <button className="icon-button" aria-label="Zoom out" disabled={zoom <= 0.6} onClick={() => setZoom((current) => Math.max(0.6, +(current - 0.1).toFixed(1)))}><ZoomOut size={16} /></button>
            <span className="zoom-label">{Math.round(zoom * 100)}%</span>
            <button className="icon-button" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((current) => Math.min(2, +(current + 0.1).toFixed(1)))}><ZoomIn size={16} /></button>
          </div>
          <button className="icon-button fullscreen-button" aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={toggleFullscreen}><Maximize2 size={15} /></button>
        </div>
        <div className="pdf-canvas-wrap">
          {busy && <div className="pdf-state"><span className="spinner" /> Opening journal…</div>}
          {error && <div className="pdf-state pdf-error">{error}</div>}
          <canvas ref={canvasRef} className={busy || error ? 'canvas-hidden' : ''} aria-label={`Journal page ${page}`} />
        </div>
      </section>
      <p className="journal-note"><LockKeyhole size={12} /> This journal is served through your authenticated session.</p>
    </main>
  );
}

export default function App() {
  const restored = useMemo(readWorkspace, []);
  const [code, setCode] = useState(restored.code);
  const [activeTab, setActiveTab] = useState(restored.activeTab);
  const [outputTab, setOutputTab] = useState('preview');
  const [consoleLines, setConsoleLines] = useState([]);
  const [isSaved, setIsSaved] = useState(true);
  const [editorPercent, setEditorPercent] = useState(52);
  const [subjects, setSubjects] = useState([]);
  const [currentSubject, setCurrentSubject] = useState(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminAuthenticated, setAdminAuthenticated] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [showAdmin, setShowAdmin] = useState(() => window.location.pathname.replace(/\/+$/, '') === '/admin');
  const [adminLoginOpen, setAdminLoginOpen] = useState(() => window.location.pathname.replace(/\/+$/, '') === '/admin');
  const [showJournal, setShowJournal] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');
  const [mobileView, setMobileView] = useState('editor');
  const [vertical, setVertical] = useState(false);
  const frameRef = useRef(null);
  const splitRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, activeTab }));
      setIsSaved(true);
    } catch (error) {
      setIsSaved(false);
      console.error('Could not save your workspace locally.', error);
    }
  }, [code, activeTab]);

  useEffect(() => {
    Promise.all([
      fetch('/api/subjects', { credentials: 'same-origin' }),
      fetch('/api/session', { credentials: 'same-origin' })
    ])
      .then(async ([subjectsResponse, sessionResponse]) => {
        if (!subjectsResponse.ok || !sessionResponse.ok) throw new Error('Could not load workspace access settings.');
        return Promise.all([subjectsResponse.json(), sessionResponse.json()]);
      })
      .then(([subjectsData, sessionData]) => {
        setSubjects(subjectsData.subjects);
        setAuthenticated(sessionData.authenticated === true);
        setCurrentSubject(sessionData.subject || null);
        setAdminAuthenticated(sessionData.adminAuthenticated === true);
        if (window.location.pathname.replace(/\/+$/, '') === '/admin') {
          setShowAdmin(true);
          if (sessionData.adminAuthenticated !== true) setAdminLoginOpen(true);
        }
      })
      .catch((error) => setWorkspaceError(error.message));
  }, []);

  useEffect(() => {
    function handleNavigation() {
      const adminRoute = window.location.pathname.replace(/\/+$/, '') === '/admin';
      setShowAdmin(adminRoute);
      setAdminLoginOpen(adminRoute && !adminAuthenticated);
    }
    window.addEventListener('popstate', handleNavigation);
    return () => window.removeEventListener('popstate', handleNavigation);
  }, [adminAuthenticated]);

  useEffect(() => {
    const node = splitRef.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setVertical(entry.contentRect.width < 720));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const handleMessage = useCallback((event) => {
    if (event.source !== frameRef.current?.contentWindow || event.data?.channel !== 'codestudio-console') return;
    setConsoleLines((current) => [...current, {
      type: event.data.type === 'error' ? 'error' : event.data.type,
      text: event.data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }].slice(-200));
  }, []);
  useEffect(() => {
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [handleMessage]);

  function runCode() {
    const bridge = `<script>
      (() => {
        const send = (type, args) => {
          let text;
          try { text = args.map(value => {
            if (value instanceof Error) return value.stack || value.message;
            if (typeof value === 'string') return value;
            try { return JSON.stringify(value); } catch { return String(value); }
          }).join(' '); } catch { text = 'Unable to format console output'; }
          parent.postMessage({ channel: 'codestudio-console', type, text }, '*');
        };
        ['log','info','warn','error','debug'].forEach(type => {
          const original = console[type].bind(console);
          console[type] = (...args) => { original(...args); send(type, args); };
        });
        addEventListener('error', event => send('error', [event.message + (event.lineno ? ' (line ' + event.lineno + ')' : '')]));
        addEventListener('unhandledrejection', event => send('error', ['Unhandled promise rejection:', event.reason]));
      })();
    <\/script>`;
    setConsoleLines([]);
    setOutputTab('preview');
    const js = code.javascript.replace(/<\/script/gi, '<\\/script');
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${code.css}</style></head><body>${code.html}${bridge}<script>${js}<\/script></body></html>`;
    if (frameRef.current) frameRef.current.srcdoc = html;
    if (window.innerWidth < 720) setMobileView('preview');
  }

  useEffect(() => {
    function onKeyDown(event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        runCode();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [code]);

  function resetCode() {
    if (!window.confirm('Reset all three files to the starter example?')) return;
    setCode({ ...initialCode });
    setConsoleLines([]);
    setIsSaved(false);
  }

  function beginResize(event) {
    event.preventDefault();
    const split = splitRef.current;
    if (!split) return;
    const bounds = split.getBoundingClientRect();
    const update = (pointerEvent) => {
      const next = vertical
        ? ((pointerEvent.clientY - bounds.top) / bounds.height) * 100
        : ((pointerEvent.clientX - bounds.left) / bounds.width) * 100;
      setEditorPercent(Math.max(28, Math.min(72, next)));
    };
    const stop = () => {
      window.removeEventListener('pointermove', update);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', update);
    window.addEventListener('pointerup', stop, { once: true });
  }

  async function logout() {
    try {
      const response = await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not sign out.');
      setAuthenticated(false);
      setCurrentSubject(null);
      setAdminAuthenticated(false);
      setShowAdmin(false);
      setShowJournal(false);
      if (window.location.pathname.replace(/\/+$/, '') === '/admin') window.history.pushState({}, '', '/');
    } catch (error) {
      setWorkspaceError(error.message);
    }
  }

  function leaveAdmin() {
    window.history.pushState({}, '', '/');
    setShowAdmin(false);
    setAdminLoginOpen(false);
  }

  if (showAdmin && adminAuthenticated) {
    return <AdminPanel onBack={leaveAdmin} onLogout={logout} onSubjectsChange={setSubjects} />;
  }
  if (showJournal && authenticated && currentSubject) {
    return <JournalViewer subject={currentSubject} onBack={() => setShowJournal(false)} onLogout={logout} />;
  }

  const currentTab = tabs.find((tab) => tab.id === activeTab);

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()} aria-label="CodeStudio home">
          <span className="brand-mark"><Code2 size={19} strokeWidth={2.2} /></span>
          <span className="brand-name">Code<span>Studio</span></span>
          <span className="brand-divider" />
          <span className="brand-caption">WEB PLAYGROUND</span>
        </a>
        <nav className="top-tabs" aria-label="Code files">
          {tabs.map((tab) => <button key={tab.id} className={`top-tab ${activeTab === tab.id ? 'selected' : ''}`} onClick={() => setActiveTab(tab.id)}><FileGlyph type={tab.icon} />{tab.title}</button>)}
        </nav>
        <div className="top-actions">
          <button className="button reset-button" onClick={resetCode} aria-label="Reset Code"><RotateCcw size={14} /><span>Reset</span></button>
          <button className="button button-run" onClick={runCode}><Play size={14} fill="currentColor" /> <span>Run</span><kbd>Ctrl ↵</kbd></button>
          <button className={`button login-button ${authenticated ? 'is-authenticated' : ''}`} onClick={() => authenticated ? setShowJournal(true) : setLoginOpen(true)} title={authenticated ? `Open ${currentSubject?.name} journal` : 'Sign in to a subject journal'}>
            {authenticated ? <Check size={15} /> : <LockKeyhole size={14} />}<span>{authenticated ? currentSubject?.name : 'Login'}</span>
          </button>
          <button className="mobile-login icon-button" onClick={() => authenticated ? setShowJournal(true) : setLoginOpen(true)} aria-label={authenticated ? `Open ${currentSubject?.name} journal` : 'Login'}><LockKeyhole size={16} /></button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-icon active" title="Explorer"><Columns2 size={17} /></div>
          <div className="sidebar-icon" title="Code files"><FileCode2 size={17} /></div>
          <div className="sidebar-bottom"><span className="avatar">C</span></div>
        </aside>
        <div className="explorer">
          <div className="explorer-heading">EXPLORER <ChevronDown size={13} /></div>
          <button className="project-heading"><ChevronDown size={13} /><span>CODESTUDIO</span><span className="project-more">•••</span></button>
          {tabs.map((tab) => <button key={tab.id} className={`file-item ${activeTab === tab.id ? 'active' : ''}`} onClick={() => setActiveTab(tab.id)}><FileGlyph type={tab.icon} />{tab.title}<span className="file-dot" /></button>)}
          <div className="explorer-footer"><span className="online-dot" /> All changes saved locally</div>
        </div>
        <main className="main-workspace">
          <div className="breadcrumb"><span>workspace</span><ChevronRight size={13} /><b>{currentTab.title}</b><span className="breadcrumb-right"><span className="online-dot" /> {isSaved ? 'Saved' : 'Saving…'}</span></div>
          <div className="mobile-switch">
            <button className={mobileView === 'editor' ? 'active' : ''} onClick={() => setMobileView('editor')}><Code2 size={14} /> Editor</button>
              <button className={mobileView === 'preview' ? 'active' : ''} onClick={() => { setMobileView('preview'); setOutputTab('preview'); }}><Expand size={14} /> Preview</button>
              <button className={mobileView === 'console' ? 'active' : ''} onClick={() => { setMobileView('console'); setOutputTab('console'); }}><Terminal size={14} /> Console {consoleLines.length > 0 && <span className="console-count">{consoleLines.length}</span>}</button>
          </div>
          <section className={`split-workspace ${vertical ? 'vertical-split' : ''}`} ref={splitRef} style={{ '--editor-percent': `${editorPercent}%` }}>
            <div className={`editor-panel ${mobileView !== 'editor' ? 'mobile-hidden' : ''}`}>
              <div className="editor-tabs">
                {tabs.map((tab) => <button key={tab.id} className={`editor-tab ${activeTab === tab.id ? 'active' : ''}`} onClick={() => setActiveTab(tab.id)}><FileGlyph type={tab.icon} />{tab.title}{activeTab === tab.id && <span className="tab-state" title="Saved">●</span>}</button>)}
                <span className="editor-tab-spacer" />
              </div>
              <div className="monaco-wrap">
                {tabs.map((tab) => <div key={tab.id} className={`monaco-instance ${activeTab === tab.id ? '' : 'monaco-hidden'}`}>
                  <Editor
                    height="100%"
                    language={tab.language}
                    theme="vs-dark"
                    value={code[tab.id]}
                    onChange={(value) => setCode((current) => ({ ...current, [tab.id]: value ?? '' }))}
                    options={{
                      minimap: { enabled: false }, fontFamily: "'JetBrains Mono', Consolas, monospace",
                      fontSize: 13, lineHeight: 22, padding: { top: 16, bottom: 20 },
                      automaticLayout: true, tabSize: 2, insertSpaces: true,
                      autoClosingBrackets: 'always', autoClosingQuotes: 'always',
                      autoIndent: 'full', bracketPairColorization: { enabled: true },
                      matchBrackets: 'always', smoothScrolling: true, scrollBeyondLastLine: false,
                      renderLineHighlight: 'line', cursorBlinking: 'smooth',
                      suggestOnTriggerCharacters: true, wordWrap: 'on', glyphMargin: false,
                      contextmenu: true, overviewRulerBorder: false, hideCursorInOverviewRuler: true
                    }}
                  />
                </div>)}
              </div>
              <div className="editor-status"><span>Ln {code[activeTab].split('\n').length}, Col 1</span><span>{currentTab.language.toUpperCase()}</span><span>UTF-8</span><span>Spaces: 2</span><span className="status-right"><Check size={12} /> Autosaved</span></div>
            </div>

            <button className={`resize-handle ${vertical ? 'horizontal' : ''}`} onPointerDown={beginResize} aria-label="Resize editor and preview" title="Drag to resize"><span /></button>

            <div className={`output-panel ${mobileView === 'editor' ? 'mobile-hidden' : ''}`}>
              <div className="output-header">
                <div className="output-tabs"><button className={outputTab === 'preview' ? 'active' : ''} onClick={() => { setOutputTab('preview'); setMobileView('preview'); }}><Expand size={13} /> Preview</button><button className={outputTab === 'console' ? 'active' : ''} onClick={() => { setOutputTab('console'); setMobileView('console'); }}><Terminal size={13} /> Console{consoleLines.some((line) => line.type === 'error') && <i className="error-dot" />}</button></div>
                <div className="output-tools">{outputTab === 'preview' && <button className="icon-button" aria-label="Refresh preview" onClick={runCode}><RotateCcw size={14} /></button>}<span className="preview-live"><i /> {outputTab === 'preview' ? 'LIVE PREVIEW' : 'DEV CONSOLE'}</span></div>
              </div>
              <div className={`preview-wrap ${outputTab === 'preview' ? '' : 'panel-hidden'}`}><iframe ref={frameRef} className="preview-frame" title="Live code preview" sandbox="allow-scripts" /><div className="preview-footer"><span><span className="online-dot" /> Preview ready</span><button onClick={runCode}><Play size={11} fill="currentColor" /> Run again</button></div></div>
              {outputTab === 'console' && <div className="console-view">
                <div className="console-caption"><span><Terminal size={13} /> CONSOLE OUTPUT</span><button onClick={() => setConsoleLines([])}>Clear</button></div>
                {consoleLines.length === 0 ? <div className="console-empty"><div className="console-prompt">›_</div><b>No output yet</b><span>Run your code to see logs and errors here.</span></div> : <div className="console-entries">{consoleLines.map((line, index) => <div className={`console-line ${line.type === 'error' ? 'line-error' : line.type === 'warn' ? 'line-warn' : ''}`} key={`${line.time}-${index}`}><span className="console-kind">{line.type === 'error' ? '×' : line.type === 'warn' ? '!' : '›'}</span><code>{line.text}</code><time>{line.time}</time></div>)}</div>}
              </div>}
            </div>
          </section>
          {workspaceError && <div className="workspace-error" role="status">{workspaceError}</div>}
        </main>
      </div>
      <footer className="statusbar"><div><span className="status-branch">⌘</span><span>main</span><span><Check size={12} /> 0 errors</span></div><div><span>CodeStudio Workspace</span><span className="status-blue">●</span><span>UTF-8</span><span>© Ready</span></div></footer>
      {loginOpen && <LoginModal subjects={subjects} onClose={() => setLoginOpen(false)} onSuccess={(subject) => { setAuthenticated(true); setCurrentSubject(subject); setLoginOpen(false); setShowJournal(true); }} />}
      {adminLoginOpen && <AdminLoginModal onClose={leaveAdmin} onSuccess={() => { setAdminAuthenticated(true); setAdminLoginOpen(false); setShowAdmin(true); }} />}
    </div>
  );
}

function FileGlyph({ type }) {
  const colors = { html: '#e67e49', css: '#579bdb', js: '#e4c556' };
  const labels = { html: '5', css: '#', js: 'JS' };
  return <span className={`file-glyph glyph-${type}`} style={{ color: colors[type] }} aria-hidden="true">{labels[type]}</span>;
}
