import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const PHOTOS_PICKER_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';

// In-memory only: NEVER persist OAuth access tokens to localStorage/sessionStorage/IndexedDB.
let cachedPhotosToken = null;
let photosTokenExpiry = 0;

export function setPhotosAccessToken(token, expiresInSec = 3500) {
  if (!token) return;
  cachedPhotosToken = token;
  photosTokenExpiry = Date.now() + Math.max(60, expiresInSec - 300) * 1000;
}

export function getPhotosAccessToken() {
  if (cachedPhotosToken && Date.now() < photosTokenExpiry) {
    return cachedPhotosToken;
  }
  cachedPhotosToken = null;
  photosTokenExpiry = 0;
  return null;
}

export function clearPhotosAccessToken() {
  cachedPhotosToken = null;
  photosTokenExpiry = 0;
}

export function normalizeLocalhostUrl() {
  if (typeof window === 'undefined') return null;
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return null;
  }
  return standaloneUrl;
}

export async function signInWithGoogle(requestPhotosScope = true, forceConsent = false) {
  const provider = new GoogleAuthProvider();
  if (requestPhotosScope) {
    provider.addScope(PHOTOS_PICKER_SCOPE);
    if (forceConsent) {
      provider.setCustomParameters({ prompt: 'consent' });
    }
  }
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken && requestPhotosScope) {
    setPhotosAccessToken(credential.accessToken);
  }
  return { user: result.user, photosToken: credential?.accessToken || null };
}

export async function signOutUser() {
  clearPhotosAccessToken();
  await signOut(auth);
}

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
};

export function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo: u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || []
    }
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}
