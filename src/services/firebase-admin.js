import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export function createFirebaseDatabase(config) {
  const appName = "permis-a-moto-netlify";
  const existing = getApps().find(app => app.name === appName);
  const app = existing || initializeApp({
    credential: cert(config.firebase.serviceAccount),
    projectId: config.firebase.projectId
  }, appName);
  return getFirestore(app);
}
