export { initializeApp } from 'firebase/app';
export { getAuth, signOut, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, reauthenticateWithPopup, signInWithCredential, reauthenticateWithCredential, deleteUser, getRedirectResult } from 'firebase/auth';
export {
  getFirestore, initializeFirestore, persistentLocalCache, persistentSingleTabManager, persistentMultipleTabManager, getDocFromCache, getDocsFromCache, getDocFromServer, doc, setDoc, getDoc, deleteDoc, updateDoc, deleteField, runTransaction,
  collection, addDoc, query, where, limit, orderBy, onSnapshot, getDocs,
  serverTimestamp, increment, writeBatch, limitToLast, Timestamp, arrayUnion, arrayRemove, startAfter, endBefore, collectionGroup, documentId,
} from 'firebase/firestore';
