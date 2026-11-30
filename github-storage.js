const pdfDirectory = 'public/journals';
const maxPdfBytes = 25 * 1024 * 1024;
const apiBaseUrl = 'https://api.github.com';

function configuration() {
  const repository = process.env.GITHUB_REPOSITORY || 'yashpawar9274/CodeStudio';
  const branch = process.env.GITHUB_BRANCH || 'main';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..')) {
    const error = new Error('GITHUB_REPOSITORY or GITHUB_BRANCH is invalid.');
    error.status = 503;
    throw error;
  }
  return { repository, branch };
}

function token() {
  const value = process.env.GITHUB_TOKEN;
  if (!value) {
    const error = new Error('GITHUB_TOKEN must be configured with repository contents write access.');
    error.status = 503;
    throw error;
  }
  return value;
}

function isPublicPdfPath(pdfPath) {
  return typeof pdfPath === 'string' && /^public\/journals\/[a-z0-9-]+\.pdf$/.test(pdfPath);
}

function contentsUrl(repository, pdfPath) {
  const encodedPath = pdfPath.split('/').map(encodeURIComponent).join('/');
  return `${apiBaseUrl}/repos/${repository}/contents/${encodedPath}`;
}

async function requestGitHub(url, accessToken, options = {}) {
  const { allowNotFound, ...requestOptions } = options;
  const response = await fetch(url, {
    ...requestOptions,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(requestOptions.body ? { 'Content-Type': 'application/json' } : {}),
      ...requestOptions.headers
    }
  });
  if (response.status === 404 && allowNotFound) return null;
  if (!response.ok) {
    const error = new Error(`GitHub rejected the file operation (HTTP ${response.status}).`);
    error.status = 502;
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

export function publicPdfPath(subjectId) {
  if (typeof subjectId !== 'string' || !/^[a-z0-9-]+$/.test(subjectId)) {
    const error = new Error('Subject ID is invalid for a public PDF path.');
    error.status = 400;
    throw error;
  }
  return `${pdfDirectory}/${subjectId}.pdf`;
}

export async function uploadPublicPdf(subject, filename, content) {
  if (!Buffer.isBuffer(content) || content.length === 0 || content.length > maxPdfBytes ||
      content.subarray(0, 5).toString('ascii') !== '%PDF-') {
    const error = new Error('The selected file is too large or does not have a valid PDF signature.');
    error.status = 415;
    throw error;
  }
  const { repository, branch } = configuration();
  const accessToken = token();
  const pdfPath = publicPdfPath(subject.id);
  const url = `${contentsUrl(repository, pdfPath)}?ref=${encodeURIComponent(branch)}`;
  const existing = await requestGitHub(url, accessToken, { allowNotFound: true });
  const subjectName = subject.name.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 80);
  const safeFilename = filename.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 120);
  const body = {
    message: `Publish ${safeFilename} for ${subjectName}`,
    content: content.toString('base64'),
    branch,
    ...(existing?.sha ? { sha: existing.sha } : {})
  };
  await requestGitHub(contentsUrl(repository, pdfPath), accessToken, {
    method: 'PUT',
    body: JSON.stringify(body)
  });
  return pdfPath;
}

export async function deletePublicPdf(pdfPath, subjectName) {
  if (!isPublicPdfPath(pdfPath)) return false;
  const { repository, branch } = configuration();
  const accessToken = token();
  const url = `${contentsUrl(repository, pdfPath)}?ref=${encodeURIComponent(branch)}`;
  const existing = await requestGitHub(url, accessToken, { allowNotFound: true });
  if (!existing?.sha) return false;
  const safeName = subjectName.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 80);
  await requestGitHub(contentsUrl(repository, pdfPath), accessToken, {
    method: 'DELETE',
    body: JSON.stringify({
      message: `Remove public journal for ${safeName}`,
      sha: existing.sha,
      branch
    })
  });
  return true;
}

export async function fetchPublicPdf(pdfPath) {
  if (!isPublicPdfPath(pdfPath)) {
    const error = new Error('A public PDF has not been published for this subject.');
    error.status = 404;
    throw error;
  }
  const { repository, branch } = configuration();
  const segments = pdfPath.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(`https://raw.githubusercontent.com/${repository}/${encodeURIComponent(branch)}/${segments}`);
  if (response.status === 404) {
    const error = new Error('The public PDF could not be found in GitHub.');
    error.status = 404;
    throw error;
  }
  if (!response.ok || !response.body) {
    const error = new Error(`The public PDF could not be fetched from GitHub (HTTP ${response.status}).`);
    error.status = 502;
    throw error;
  }
  return response;
}

export { isPublicPdfPath, maxPdfBytes };
