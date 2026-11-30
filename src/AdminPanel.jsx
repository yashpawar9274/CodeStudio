import { useEffect, useRef, useState } from 'react';
import { uploadPresigned } from '@vercel/blob/client';
import {
  ArrowLeft, Check, FilePlus2, FileText, KeyRound, LockKeyhole,
  LogOut, Plus, ShieldCheck, Trash2, Upload, X
} from 'lucide-react';

const MAX_PDF_BYTES = 25 * 1024 * 1024;

async function requestJson(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function AdminPanel({ onBack, onLogout, onSubjectsChange }) {
  const [subjects, setSubjects] = useState([]);
  const [uploadMode, setUploadMode] = useState('multipart');
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadSubject, setUploadSubject] = useState('');
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadError, setUploadError] = useState('');
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploading, setUploading] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [addingSubject, setAddingSubject] = useState(false);
  const [addError, setAddError] = useState('');
  const [addStatus, setAddStatus] = useState('');
  const [passwordSubject, setPasswordSubject] = useState('');
  const [replacementPassword, setReplacementPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordStatus, setPasswordStatus] = useState('');
  const [busySubject, setBusySubject] = useState('');
  const fileInput = useRef(null);

  async function refreshSubjects() {
    const data = await requestJson('/api/admin/subjects');
    setSubjects(data.subjects);
    setUploadMode(data.uploadMode || 'multipart');
    onSubjectsChange(data.subjects);
  }

  useEffect(() => {
    refreshSubjects()
      .catch((error) => setPageError(error.message))
      .finally(() => setLoading(false));
  }, []);

  function openUploader(subjectName = '') {
    setUploadSubject(subjectName);
    setUploadFile(null);
    setUploadError('');
    setUploadStatus('');
    setUploadOpen(true);
  }

  function chooseFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setUploadFile(null);
      setUploadError('Choose a file with a .pdf extension.');
      setUploadStatus('');
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setUploadFile(null);
      setUploadError('PDF files must be 25 MB or smaller.');
      setUploadStatus('');
      return;
    }
    setUploadFile(file);
    setUploadError('');
    setUploadStatus('');
  }

  async function submitUpload(event) {
    event.preventDefault();
    setUploadError('');
    setUploadStatus('');
    if (!uploadSubject.trim()) {
      setUploadError('Enter the subject name for this PDF.');
      return;
    }
    if (!uploadFile) {
      setUploadError('Select or drop a PDF file first.');
      return;
    }
    setUploading(true);
    try {
      let response;
      if (uploadMode === 'vercel-blob') {
        const normalizedName = uploadSubject.trim().toLocaleLowerCase('en');
        const subject = subjects.find((item) =>
          item.name.toLocaleLowerCase('en') === normalizedName || item.id.toLocaleLowerCase('en') === normalizedName
        );
        if (!subject) throw new Error('Subject not found. Add the subject before uploading its PDF.');
        const pathname = `journals/${subject.id}/${window.crypto.randomUUID()}.pdf`;
        const blob = await uploadPresigned(pathname, uploadFile, {
          access: 'private',
          contentType: 'application/pdf',
          multipart: uploadFile.size > 4.5 * 1024 * 1024,
          handleUploadUrl: '/api/admin/pdfs/upload-token',
          clientPayload: JSON.stringify({ subjectId: subject.id, originalName: uploadFile.name })
        });
        response = await requestJson('/api/admin/pdfs/finalize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subjectId: subject.id, pathname: blob.pathname, originalName: uploadFile.name })
        });
      } else {
        const body = new FormData();
        body.set('subjectName', uploadSubject.trim());
        body.set('pdf', uploadFile);
        response = await requestJson('/api/admin/pdfs', { method: 'POST', body });
      }
      setUploadStatus(`${response.subject.pdfFilename} uploaded successfully for ${response.subject.name}.`);
      setUploadFile(null);
      await refreshSubjects();
    } catch (error) {
      setUploadError(error.message);
    } finally {
      setUploading(false);
    }
  }

  async function addSubject(event) {
    event.preventDefault();
    setAddError('');
    setAddStatus('');
    setAddingSubject(true);
    try {
      const response = await requestJson('/api/admin/subjects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName, password: newPassword })
      });
      setNewName('');
      setNewPassword('');
      setAddStatus(`${response.subject.name} added. You can upload its journal now.`);
      await refreshSubjects();
    } catch (error) {
      setAddError(error.message);
    } finally {
      setAddingSubject(false);
    }
  }

  async function deletePdf(subject) {
    if (!window.confirm(`Remove the PDF for ${subject.name}? This will make its journal unavailable until another PDF is uploaded.`)) return;
    setPageError('');
    setBusySubject(subject.id);
    try {
      await requestJson(`/api/admin/subjects/${encodeURIComponent(subject.id)}/pdf`, { method: 'DELETE' });
      await refreshSubjects();
    } catch (error) {
      setPageError(error.message);
    } finally {
      setBusySubject('');
    }
  }

  async function saveSubjectPassword(event) {
    event.preventDefault();
    setPasswordError('');
    setPasswordStatus('');
    setBusySubject(passwordSubject);
    try {
      await requestJson(`/api/admin/subjects/${encodeURIComponent(passwordSubject)}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: replacementPassword })
      });
      setReplacementPassword('');
      setPasswordStatus('Subject password updated.');
      setPasswordSubject('');
    } catch (error) {
      setPasswordError(error.message);
    } finally {
      setBusySubject('');
    }
  }

  return (
    <main className="admin-screen">
      <header className="admin-topbar">
        <button className="button button-quiet" onClick={onBack}><ArrowLeft size={15} /> Back to editor</button>
        <div className="admin-topbar-right"><span className="admin-session"><ShieldCheck size={14} /> ADMIN SESSION</span><button className="button button-quiet" onClick={onLogout}><LogOut size={14} /> Sign out</button></div>
      </header>

      <div className="admin-content">
        <div className="admin-title-row">
          <div>
            <div className="eyebrow">JOURNAL ADMINISTRATION</div>
            <h1>PDF library</h1>
            <p>Manage subject access and the private journals available to your workspace.</p>
          </div>
          <button className="button button-primary upload-launch" onClick={() => openUploader()}><Upload size={15} /> Upload PDF</button>
        </div>

        {pageError && <div className="admin-alert" role="alert">{pageError}</div>}

        <section className="admin-subjects-section">
          <div className="admin-section-heading"><div><h2>Subjects</h2><p>{loading ? 'Loading subjects…' : `${subjects.length} subject${subjects.length === 1 ? '' : 's'} configured`}</p></div></div>
          <div className="admin-subject-list">
            {!loading && subjects.length === 0 && <div className="admin-empty">No subjects have been added yet.</div>}
            {subjects.map((subject) => (
              <article className="admin-subject-card" key={subject.id}>
                <div className="subject-file-icon"><FileText size={18} /></div>
                <div className="admin-subject-info">
                  <div className="admin-subject-name">{subject.name}<span className="subject-id">{subject.id}</span></div>
                  <div className={`pdf-status ${subject.hasPdf ? 'has-pdf' : 'no-pdf'}`}>
                    <span className="status-indicator" />
                    {subject.hasPdf ? <><span>{subject.pdfFilename}</span><span className="pdf-status-label">Available</span></> : 'No PDF uploaded'}
                  </div>
                </div>
                <div className="admin-subject-actions">
                  <button className="button subject-action" onClick={() => openUploader(subject.name)}><Upload size={13} /> {subject.hasPdf ? 'Replace' : 'Upload PDF'}</button>
                  <button className="icon-button" aria-label={`Set ${subject.name} password`} title="Set subject password" onClick={() => { setPasswordSubject(passwordSubject === subject.id ? '' : subject.id); setPasswordError(''); setPasswordStatus(''); }}><KeyRound size={15} /></button>
                  {subject.hasPdf && <button className="icon-button danger-icon" aria-label={`Delete ${subject.name} PDF`} title="Delete PDF" disabled={busySubject === subject.id} onClick={() => deletePdf(subject)}><Trash2 size={15} /></button>}
                </div>
                {passwordSubject === subject.id && <form className="subject-password-form" onSubmit={saveSubjectPassword}>
                  <label htmlFor={`password-${subject.id}`}>New password for {subject.name}</label>
                  <div className="password-form-row"><input id={`password-${subject.id}`} type="password" autoComplete="new-password" minLength={8} maxLength={1024} required value={replacementPassword} onChange={(event) => setReplacementPassword(event.target.value)} placeholder="At least 8 characters" /><button className="button button-primary" disabled={busySubject === subject.id}>Save password</button></div>
                  {passwordError && <span className="form-error">{passwordError}</span>}
                </form>}
              </article>
            ))}
          </div>
          {passwordStatus && <div className="inline-success"><Check size={14} /> {passwordStatus}</div>}
        </section>

        <section className="add-subject-section">
          <div className="add-subject-icon"><Plus size={18} /></div>
          <div className="add-subject-copy"><h2>Add a subject</h2><p>Create a subject login, then upload its PDF to make it available in the workspace.</p></div>
          <form className="add-subject-form" onSubmit={addSubject}>
            <label htmlFor="new-subject-name">Subject name</label>
            <input id="new-subject-name" value={newName} maxLength={48} onChange={(event) => setNewName(event.target.value)} placeholder="e.g. Cloud Computing" required />
            <label htmlFor="new-subject-password">Subject password</label>
            <input id="new-subject-password" type="password" autoComplete="new-password" minLength={8} maxLength={1024} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="At least 8 characters" required />
            <button className="button button-primary" disabled={addingSubject}><Plus size={14} /> {addingSubject ? 'Adding…' : 'Add subject'}</button>
            {addError && <div className="form-error">{addError}</div>}
            {addStatus && <div className="inline-success"><Check size={14} /> {addStatus}</div>}
          </form>
        </section>
        <p className="admin-security-note"><LockKeyhole size={12} /> PDFs are stored outside the public web directory and served only to authorized sessions.</p>
      </div>

      {uploadOpen && <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !uploading && setUploadOpen(false)}>
        <section className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="upload-title">
          <button className="icon-button modal-close" type="button" disabled={uploading} onClick={() => setUploadOpen(false)} aria-label="Close upload"><X size={17} /></button>
          <div className="modal-icon"><FilePlus2 size={19} /></div>
          <div className="eyebrow">PRIVATE JOURNAL STORAGE</div>
          <h2 id="upload-title">Upload a PDF</h2>
          <p className="modal-description">Choose a subject and select a PDF. Uploading to a subject with a journal replaces its current PDF.</p>
          <form onSubmit={submitUpload}>
            <label htmlFor="upload-subject-name">Subject name</label>
            <input id="upload-subject-name" list="available-subjects" value={uploadSubject} onChange={(event) => setUploadSubject(event.target.value)} placeholder="Enter an existing subject name" required />
            <datalist id="available-subjects">{subjects.map((subject) => <option value={subject.name} key={subject.id} />)}</datalist>
            <label htmlFor="pdf-file">PDF file <span className="label-note">MAX 25 MB</span></label>
            <label className={`drop-zone ${uploadFile ? 'has-file' : ''}`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); chooseFile(event.dataTransfer.files[0]); }}>
              <input ref={fileInput} id="pdf-file" type="file" accept=".pdf,application/pdf" onChange={(event) => chooseFile(event.target.files[0])} />
              {uploadFile ? <><div className="drop-icon"><FileText size={18} /></div><b>{uploadFile.name}</b><span>{formatSize(uploadFile.size)} · ready to upload</span></> : <><div className="drop-icon"><Upload size={18} /></div><b>Drop your PDF here</b><span>or click to browse your computer</span></>}
            </label>
            <div className="upload-feedback" aria-live="polite">{uploadError && <span className="form-error">{uploadError}</span>}{uploadStatus && <span className="inline-success"><Check size={14} /> {uploadStatus}</span>}</div>
            <div className="modal-actions"><button type="button" className="button button-quiet" disabled={uploading} onClick={() => setUploadOpen(false)}>Cancel</button><button type="submit" className="button button-primary" disabled={uploading}>{uploading ? 'Uploading…' : 'Upload PDF'} <Upload size={14} /></button></div>
          </form>
        </section>
      </div>}
    </main>
  );
}
