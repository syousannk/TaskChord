// Vercelの環境変数からFirebase公開設定を返すAPI（firebase-config.jsの代わりに使用可能）
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const config = {
    apiKey: process.env.FIREBASE_API_KEY || '',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
    appId: process.env.FIREBASE_APP_ID || ''
  };
  res.status(200).json(config);
}
