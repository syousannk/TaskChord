import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  OAuthProvider,
  EmailAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updateProfile,
  verifyBeforeUpdateEmail,
  sendEmailVerification,
  updatePassword,
  sendPasswordResetEmail,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  deleteUser
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js';

// Apple Developer Program 登録＆App Store Connect 課金設定完了後に true へ切り替えると Web 版の利用ロックが有効になります
const ENFORCE_SUBSCRIPTION_GATE = true;
const DEMO_URL_PARAMS = new URLSearchParams(location.search);
const IS_DEMO_MODE = DEMO_URL_PARAMS.get('demo') === '1';
const IS_DEMO_IPHONE = IS_DEMO_MODE && DEMO_URL_PARAMS.get('device') === 'iphone';

let app = null;
let auth = null;
let db = null;
let currentUser = null;
let unsubscribeDoc = null;
let unsubscribeSub = null;
let currentSubscription = null;
let saveDebounceTimer = null;
let lastUploadedJson = '';
let hasCompletedInitialSync = false;
let authModeTab = 'login'; // 'login' | 'signup'

function toast(msg, type = 'info') {
  if (typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    alert(msg);
  }
}

async function resolveFirebaseConfig() {
  let cfg = (window.FIREBASE_MANUAL_CONFIG && window.FIREBASE_MANUAL_CONFIG.apiKey)
    ? window.FIREBASE_MANUAL_CONFIG
    : null;
  if (!cfg) {
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const remote = await res.json();
        if (remote && remote.apiKey && remote.projectId) cfg = remote;
      }
    } catch (e) {}
  }
  if (!cfg) {
    try {
      const res = await fetch('/__/firebase/init.json');
      if (res.ok) {
        const remote = await res.json();
        if (remote && remote.apiKey && remote.projectId) cfg = remote;
      }
    } catch (e) {}
  }
  return cfg;
}

function getUserDocRef(uid) {
  return doc(db, 'users', uid, 'data', 'todoCanvas');
}

function getAttachmentDocRef(uid, attId) {
  const safeId = String(attId || '').replace(/\//g, '_');
  return doc(db, 'users', uid, 'data', `att_${safeId}`);
}

const uploadedAttachmentIds = new Set();
const attachmentDataCache = new Map();

async function extractAndUploadAttachments(uid, payloadObj) {
  if (!payloadObj || !Array.isArray(payloadObj.items)) return payloadObj;
  const cloned = JSON.parse(JSON.stringify(payloadObj));
  const toUpload = [];
  const processArr = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const att of arr) {
      if (!att || !att.id || !att.dataBase64) continue;
      const cacheKey = `${uid}::${att.id}`;
      attachmentDataCache.set(cacheKey, att.dataBase64);
      if (!uploadedAttachmentIds.has(cacheKey)) {
        toUpload.push({ id: att.id, b64: att.dataBase64, cacheKey });
      }
      att.dataBase64 = '';
      att.storedInSubcollection = true;
    }
  };
  for (const item of cloned.items) {
    if (!Array.isArray(item.tasks)) continue;
    for (const task of item.tasks) {
      processArr(task.attachments);
      if (Array.isArray(task.subtasks)) {
        for (const sub of task.subtasks) processArr(sub.attachments);
      }
    }
  }
  if (toUpload.length > 0) {
    await Promise.all(toUpload.map(async (entry) => {
      await setDoc(getAttachmentDocRef(uid, entry.id), {
        dataBase64: entry.b64,
        updatedAt: new Date().toISOString()
      }, { merge: true });
      uploadedAttachmentIds.add(entry.cacheKey);
    }));
  }
  return cloned;
}

async function hydrateRemoteAttachments(uid, parsed) {
  if (!parsed || !Array.isArray(parsed.items)) return parsed;
  const missingIds = new Set();
  const scanArr = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const att of arr) {
      if (!att || !att.id) continue;
      const cacheKey = `${uid}::${att.id}`;
      if (att.dataBase64) {
        attachmentDataCache.set(cacheKey, att.dataBase64);
      } else if (!attachmentDataCache.has(cacheKey)) {
        missingIds.add(att.id);
      }
    }
  };
  for (const item of parsed.items) {
    if (!Array.isArray(item.tasks)) continue;
    for (const task of item.tasks) {
      scanArr(task.attachments);
      if (Array.isArray(task.subtasks)) {
        for (const sub of task.subtasks) scanArr(sub.attachments);
      }
    }
  }
  if (missingIds.size > 0) {
    await Promise.all(Array.from(missingIds).map(async (attId) => {
      try {
        const snap = await getDoc(getAttachmentDocRef(uid, attId));
        if (snap.exists() && snap.data()?.dataBase64) {
          const cacheKey = `${uid}::${attId}`;
          attachmentDataCache.set(cacheKey, snap.data().dataBase64);
          uploadedAttachmentIds.add(cacheKey);
        }
      } catch (e) {
        console.warn('Attachment fetch error:', attId, e);
      }
    }));
  }
  const fillArr = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const att of arr) {
      if (!att || !att.id || att.dataBase64) continue;
      const cached = attachmentDataCache.get(`${uid}::${att.id}`);
      if (cached) att.dataBase64 = cached;
    }
  };
  for (const item of parsed.items) {
    if (!Array.isArray(item.tasks)) continue;
    for (const task of item.tasks) {
      fillArr(task.attachments);
      if (Array.isArray(task.subtasks)) {
        for (const sub of task.subtasks) fillArr(sub.attachments);
      }
    }
  }
  return parsed;
}

function getUserSubscriptionRef(uid) {
  return doc(db, 'users', uid, 'subscription', 'status');
}

function isSubscriptionEntitled(sub) {
  if (!sub) return false;
  if (sub.status !== 'trial' && sub.status !== 'active') return false;
  if (sub.expiresAt) {
    const exp = new Date(sub.expiresAt);
    if (!Number.isNaN(exp.getTime()) && exp.getTime() <= Date.now()) return false;
  }
  return true;
}

function updateSubscriptionUI(sub) {
  currentSubscription = sub || null;
  const labelEl = document.getElementById('fb-subscription-status-display');
  const lockModal = document.getElementById('modal-subscription-lock');
  const entitled = isSubscriptionEntitled(sub);

  if (labelEl) {
    if (entitled) {
      let expStr = '';
      if (sub.expiresAt) {
        const d = new Date(sub.expiresAt);
        if (!Number.isNaN(d.getTime())) {
          expStr = `（〜${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}）`;
        }
      }
      labelEl.textContent = `${sub.planLabel || '契約中'}${expStr}`;
    } else if (!ENFORCE_SUBSCRIPTION_GATE) {
      labelEl.textContent = `${sub?.planLabel || '未契約'}（制限オフ）`;
    } else {
      labelEl.textContent = sub?.planLabel || '未契約';
    }
  }

  const shouldReadOnly = !!(ENFORCE_SUBSCRIPTION_GATE && currentUser && !entitled);
  const prevReadOnly = !!window.__isReadOnlySubscription;
  window.__isReadOnlySubscription = shouldReadOnly;
  document.body.classList.toggle('sub-readonly-active', shouldReadOnly);
  document.getElementById('sub-readonly-banner')?.classList.toggle('hidden', !shouldReadOnly);
  document.body.classList.remove('sub-lock-active');
  if (lockModal) lockModal.classList.add('hidden');
  if (prevReadOnly !== shouldReadOnly && typeof window.onReadOnlyModeChanged === 'function') {
    window.onReadOnlyModeChanged();
  }
}

async function startSubscriptionSync(user) {
  if (unsubscribeSub) {
    unsubscribeSub();
    unsubscribeSub = null;
  }
  const ref = getUserSubscriptionRef(user.uid);
  try {
    const snap = await getDoc(ref);
    updateSubscriptionUI(snap.exists() ? snap.data() : null);
  } catch (e) {
    console.error('Subscription fetch error:', e);
    updateSubscriptionUI(null);
  }
  unsubscribeSub = onSnapshot(ref, (snap) => {
    updateSubscriptionUI(snap.exists() ? snap.data() : null);
  }, (err) => {
    console.error('Subscription onSnapshot error:', err);
  });
}

function formatSyncTime() {
  const now = new Date();
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const w = weekdays[now.getDay()];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${m}/${d}(${w}) ${hh}:${mm}`;
}

function updateHeaderAccountUI() {
  const btn = document.getElementById('btn-account-modal');
  const label = document.getElementById('header-account-label');
  const iconWrap = document.getElementById('header-account-icon-wrap');
  const statusBox = document.getElementById('file-sync-status');
  const statusLabel = document.getElementById('sync-status-label');
  const dot = document.getElementById('sync-dot');

  if (currentUser) {
    const name = currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : 'アカウント');
    if (label) label.textContent = name;
    if (iconWrap) {
      iconWrap.innerHTML = '<svg class="w-4 h-4" style="color: var(--text-primary);" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 4a3.2 3.2 0 1 1-3.2 3.2A3.2 3.2 0 0 1 12 6Zm0 13.4a7.3 7.3 0 0 1-5.8-2.9 6.3 6.3 0 0 1 11.6 0A7.3 7.3 0 0 1 12 19.4Z"/></svg>';
    }
    if (btn) btn.title = `${currentUser.email || name}（アカウント設定）`;
    if (statusBox && statusLabel) {
      if (dot) dot.style.background = 'var(--text-primary)';
      statusLabel.textContent = `同期:${formatSyncTime()}`;
    }
  } else {
    if (label) label.textContent = 'ログイン';
    if (iconWrap) {
      iconWrap.innerHTML = '<svg class="w-4 h-4 text-sec" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>';
    }
    if (dot) dot.style.background = 'var(--text-tertiary)';
    if (btn) btn.title = 'ログイン・アカウント作成';
  }
  renderAccountModalState();
}

function renderAccountModalState() {
  const guestPanel = document.getElementById('fb-guest-panel');
  const memberPanel = document.getElementById('fb-member-panel');
  const configWarn = document.getElementById('fb-config-warning');
  const demoNotice = document.getElementById('fb-demo-readonly-notice');
  const closeBtn = document.getElementById('fb-modal-close-btn');
  if (!guestPanel || !memberPanel) return;

  if (IS_DEMO_MODE) {
    if (closeBtn) {
      closeBtn.classList.remove('invisible', 'pointer-events-none');
    }
    if (configWarn) configWarn.classList.add('hidden');
    if (demoNotice) demoNotice.classList.remove('hidden');
    guestPanel.classList.remove('hidden');
    memberPanel.classList.add('hidden');
    guestPanel.querySelectorAll('input, button').forEach(el => {
      el.disabled = true;
      if (el.tagName === 'INPUT') el.readOnly = true;
      el.tabIndex = -1;
      el.classList.add('demo-locked-control');
    });
    return;
  }

  if (demoNotice) demoNotice.classList.add('hidden');

  if (closeBtn) {
    const mustLogin = !!(auth && !currentUser);
    closeBtn.classList.toggle('invisible', mustLogin);
    closeBtn.classList.toggle('pointer-events-none', mustLogin);
  }

  if (!auth) {
    if (configWarn) configWarn.classList.remove('hidden');
  } else {
    if (configWarn) configWarn.classList.add('hidden');
  }

  if (currentUser) {
    guestPanel.classList.add('hidden');
    memberPanel.classList.remove('hidden');

    const providers = (currentUser.providerData || []).map(p => p.providerId);
    const isPasswordUser = providers.includes('password');
    const providerNames = [];
    if (providers.includes('apple.com')) providerNames.push('Appleアカウント');
    if (providers.includes('google.com')) providerNames.push('Googleアカウント');
    if (isPasswordUser) providerNames.push('メールアドレス');
    const providerLabel = providerNames.length ? providerNames.join(' ＋ ') : 'アカウント';

    const nameEl = document.getElementById('fb-profile-name-display');
    const emailEl = document.getElementById('fb-profile-email-display');
    const provEl = document.getElementById('fb-profile-provider-display');
    const editNameInput = document.getElementById('fb-edit-name');
    const editEmailInput = document.getElementById('fb-edit-email');
    const emailPwBlock = document.getElementById('fb-email-password-section');
    const deletePwWrap = document.getElementById('fb-delete-password-wrap');

    if (nameEl) nameEl.textContent = currentUser.displayName || '（表示名未設定）';
    if (emailEl) emailEl.textContent = currentUser.email || '（メール未設定）';
    if (provEl) provEl.textContent = providerLabel;
    if (editNameInput && !editNameInput.value) editNameInput.value = currentUser.displayName || '';
    if (editEmailInput && !editEmailInput.value) editEmailInput.value = currentUser.email || '';
    if (editNameInput) editNameInput.dataset.orig = currentUser.displayName || '';
    if (editEmailInput) editEmailInput.dataset.orig = currentUser.email || '';

    if (emailPwBlock) emailPwBlock.classList.toggle('hidden', !isPasswordUser);
    if (deletePwWrap) deletePwWrap.classList.toggle('hidden', !isPasswordUser);
    window.TodoFirebase?.syncAccountEditButtons?.();
  } else {
    guestPanel.classList.remove('hidden');
    memberPanel.classList.add('hidden');
  }
}

async function applyRemotePayload(payloadStr) {
  if (!payloadStr || payloadStr === lastUploadedJson) return;
  try {
    const parsed = JSON.parse(payloadStr);
    if (!parsed || !Array.isArray(parsed.items)) return;
    if (currentUser?.uid) {
      await hydrateRemoteAttachments(currentUser.uid, parsed);
    }

    // 文字入力中のみUI崩れを避けるため描画を抑制（チェックボックス・スライダー等の設定操作は除外）
    const activeEl = document.activeElement;
    const isTyping = !!(activeEl && (
      activeEl.tagName === 'TEXTAREA' ||
      (activeEl.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button', 'submit', 'color'].includes((activeEl.type || '').toLowerCase()))
    ));

    if (typeof window.__applyFirebasePayload === 'function') {
      window.__applyFirebasePayload(parsed, isTyping);
    }
    lastUploadedJson = payloadStr;
    updateHeaderAccountUI();
  } catch (e) {
    console.error('Failed to parse Firestore payload:', e);
  }
}

async function startFirestoreSync(user) {
  if (unsubscribeDoc) {
    unsubscribeDoc();
    unsubscribeDoc = null;
  }
  clearTimeout(saveDebounceTimer);
  hasCompletedInitialSync = false;
  // 別アカウントのデータ混在を防ぐため、同期開始前にローカルデータを初期化
  lastUploadedJson = '';
  if (typeof window.__clearLocalTodoData === 'function') {
    window.__clearLocalTodoData();
  }
  const ref = getUserDocRef(user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data()?.payloadJson) {
      await applyRemotePayload(snap.data().payloadJson);
      hasCompletedInitialSync = true;
    } else if (window.__isReadOnlySubscription) {
      // 閲覧専用モードではクラウド未作成時にローカル空データで上書きしない
      hasCompletedInitialSync = true;
    } else if (typeof window.__buildCurrentPayload === 'function') {
      // 初回ログイン時はローカルのTodoデータをFirestoreへ初期保存
      const initialPayload = await extractAndUploadAttachments(user.uid, window.__buildCurrentPayload());
      const jsonStr = JSON.stringify(initialPayload);
      lastUploadedJson = jsonStr;
      await setDoc(ref, {
        payloadJson: jsonStr,
        lastModified: new Date().toISOString()
      }, { merge: true });
      hasCompletedInitialSync = true;
      toast('ローカルデータをクラウドへ初期同期しました', 'success');
    }
  } catch (e) {
    console.error('Initial sync error:', e);
    toast('クラウド読込エラーが発生しました', 'error');
  }

  unsubscribeDoc = onSnapshot(ref, (snap) => {
    if (snap.exists() && snap.data()?.payloadJson) {
      hasCompletedInitialSync = true;
      applyRemotePayload(snap.data().payloadJson);
    }
  }, (err) => {
    console.error('Firestore onSnapshot error:', err);
  });
}

async function pushPayloadToFirestore(payloadObj, immediate = false) {
  // 初回クラウド読込完了前はローカルの古い／空データでFirestoreを上書きしないよう完全ブロック
  if (!currentUser || !db || !hasCompletedInitialSync) return false;
  const uid = currentUser.uid;

  const execSave = async () => {
    try {
      if (!currentUser || currentUser.uid !== uid || !hasCompletedInitialSync) return false;
      if (window.__isReadOnlySubscription) {
        // 閲覧専用モードではサーバー側のタスク・タブ（items / customTags）を一切書き換えず、settings のみ安全マージする
        const snap = await getDoc(getUserDocRef(uid));
        if (!snap.exists() || !snap.data()?.payloadJson) return false;
        const serverObj = JSON.parse(snap.data().payloadJson);
        if (!serverObj || !Array.isArray(serverObj.items)) return false;
        const mergedObj = {
          ...serverObj,
          settings: (payloadObj && typeof payloadObj.settings === 'object') ? payloadObj.settings : (serverObj.settings || {})
        };
        const jsonStr = JSON.stringify(mergedObj);
        if (jsonStr === lastUploadedJson && !immediate) return true;
        lastUploadedJson = jsonStr;
        await setDoc(getUserDocRef(uid), {
          payloadJson: jsonStr,
          lastModified: new Date().toISOString()
        }, { merge: true });
        updateHeaderAccountUI();
        return true;
      }
      const strippedObj = await extractAndUploadAttachments(uid, payloadObj);
      const jsonStr = JSON.stringify(strippedObj);
      if (jsonStr === lastUploadedJson && !immediate) return true;
      lastUploadedJson = jsonStr;
      await setDoc(getUserDocRef(uid), {
        payloadJson: jsonStr,
        lastModified: new Date().toISOString()
      }, { merge: true });
      updateHeaderAccountUI();
      return true;
    } catch (e) {
      console.error('Firestore save error:', e);
      toast('クラウドへの保存に失敗しました', 'error');
      return false;
    }
  };

  if (immediate) {
    clearTimeout(saveDebounceTimer);
    return await execSave();
  }
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(execSave, 350);
  return true;
}

function showAuthFeedback(msg, kind = 'error') {
  const box = document.getElementById('fb-auth-feedback');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
  if (kind === 'success') {
    box.style.background = 'rgba(52, 199, 89, 0.14)';
    box.style.color = '#1b8a3a';
  } else {
    box.style.background = 'rgba(255, 59, 48, 0.12)';
    box.style.color = 'var(--ios-red)';
  }
}

function friendlyAuthError(err) {
  const code = err?.code || '';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
    return 'メールアドレス又はパスワードが正しくありません';
  }
  if (code.includes('email-already-in-use')) return 'このメールアドレスは既に登録されています';
  if (code.includes('weak-password')) return 'パスワードは6文字以上にしてください';
  if (code.includes('invalid-email')) return 'メールアドレスの形式が正しくありません';
  if (code.includes('requires-recent-login')) return 'セキュリティのため一度ログアウトして再ログイン後にお試しください';
  if (code.includes('popup-closed-by-user')) return 'ログインがキャンセルされました';
  return err?.message || '認証エラーが発生しました';
}

window.TodoFirebase = {
  isConfigured: () => !!auth,
  isSignedIn: () => !!currentUser,
  getUser: () => currentUser,
  pushPayload: pushPayloadToFirestore,

  openModal() {
    if (typeof window.closeDropdowns === 'function') window.closeDropdowns();
    renderAccountModalState();
    document.getElementById('modal-account')?.classList.remove('hidden');
  },

  closeModal() {
    // Firebase設定済みかつ未ログイン時はログイン必須のため閉じない
    if (auth && !currentUser) return;
    document.getElementById('modal-account')?.classList.add('hidden');
  },

  switchAuthTab() {
    authModeTab = 'login';
  },

  togglePasswordVisibility(inputId, btnEl) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    if (btnEl) {
      btnEl.innerHTML = isHidden
        ? '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2M1 1l22 22"/></svg>'
        : '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
    }
  },

  async loginWithApple() {
    if (IS_DEMO_MODE) return;
    showAuthFeedback('');
    if (!auth) {
      showAuthFeedback('サーバー設定が未完了です');
      toast('サーバー設定が未完了です', 'warning');
      return;
    }
    try {
      const provider = new OAuthProvider('apple.com');
      provider.addScope('email');
      provider.addScope('name');
      provider.setCustomParameters({ locale: 'ja' });
      await signInWithPopup(auth, provider);
      showAuthFeedback('');
      toast('Appleアカウントでログインしました', 'success');
      this.closeModal();
    } catch (e) {
      const msg = friendlyAuthError(e);
      showAuthFeedback(msg, 'error');
      toast(msg, 'error');
    }
  },

  async loginWithGoogle() {
    if (IS_DEMO_MODE) return;
    showAuthFeedback('');
    if (!auth) {
      showAuthFeedback('サーバー設定が未完了です');
      toast('サーバー設定が未完了です', 'warning');
      return;
    }
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
      showAuthFeedback('');
      toast('Googleアカウントでログインしました', 'success');
      this.closeModal();
    } catch (e) {
      const msg = friendlyAuthError(e);
      showAuthFeedback(msg, 'error');
      toast(msg, 'error');
    }
  },

  async submitEmailAuth() {
    if (IS_DEMO_MODE) return;
    showAuthFeedback('');
    if (!auth) {
      showAuthFeedback('サーバー設定が未完了です');
      toast('サーバー設定が未完了です', 'warning');
      return;
    }
    const email = (document.getElementById('fb-auth-email')?.value || '').trim();
    const pw = document.getElementById('fb-auth-password')?.value || '';
    if (!email || !pw) {
      const msg = 'メールアドレスとパスワードを入力してください';
      showAuthFeedback(msg, 'error');
      toast(msg, 'warning');
      return;
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, email, pw);
      if (!cred.user.emailVerified) {
        await signOut(auth);
        const msg = 'メールアドレスの確認が完了していません。確認メール内のリンクを開いてからログインしてください。';
        showAuthFeedback(msg, 'error');
        const box = document.getElementById('fb-auth-feedback');
        if (box) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = '確認メールを再送する';
          btn.style.cssText = 'display:inline-block;margin-top:6px;padding:4px 10px;border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;font-size:12px;font-weight:700;cursor:pointer;';
          btn.onclick = () => this.resendVerificationEmail();
          box.appendChild(document.createElement('br'));
          box.appendChild(btn);
        }
        toast(msg, 'error');
        return;
      }
      showAuthFeedback('');
      toast('ログインしました', 'success');
      this.closeModal();
    } catch (e) {
      const msg = friendlyAuthError(e);
      showAuthFeedback(msg, 'error');
      toast(msg, 'error');
    }
  },

  async resendVerificationEmail() {
    showAuthFeedback('');
    if (!auth) return;
    const email = (document.getElementById('fb-auth-email')?.value || '').trim();
    const pw = document.getElementById('fb-auth-password')?.value || '';
    if (!email || !pw) {
      const msg = '確認メールを再送するにはメールアドレスとパスワードを入力してください';
      showAuthFeedback(msg, 'error');
      toast(msg, 'warning');
      return;
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, email, pw);
      if (cred.user.emailVerified) {
        showAuthFeedback('');
        toast('確認済みのためログインしました', 'success');
        this.closeModal();
        return;
      }
      await sendEmailVerification(cred.user);
      await signOut(auth);
      const msg = `${email} 宛に確認メールを再送信しました。メール内のリンクを開いてからログインしてください。`;
      showAuthFeedback(msg, 'success');
      toast('確認メールを再送信しました', 'success');
    } catch (e) {
      const msg = friendlyAuthError(e);
      showAuthFeedback(msg, 'error');
      toast(msg, 'error');
    }
  },

  async sendPasswordReset() {
    if (IS_DEMO_MODE) return;
    showAuthFeedback('');
    if (!auth) return;
    const email = (document.getElementById('fb-auth-email')?.value || '').trim();
    if (!email) {
      const msg = 'パスワード再設定メールを送るメールアドレスを入力してください';
      showAuthFeedback(msg, 'error');
      toast(msg, 'warning');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      const msg = `${email} 宛にパスワード再設定メールを送信しました`;
      showAuthFeedback(msg, 'success');
      toast('パスワード再設定メールを送信しました', 'success');
    } catch (e) {
      const msg = friendlyAuthError(e);
      showAuthFeedback(msg, 'error');
      toast(msg, 'error');
    }
  },

  syncAccountEditButtons() {
    const nameInput = document.getElementById('fb-edit-name');
    const nameBtn = document.getElementById('fb-edit-name-btn');
    if (nameInput && nameBtn) {
      const origName = (nameInput.dataset.orig ?? currentUser?.displayName ?? '').trim();
      const curName = (nameInput.value || '').trim();
      nameBtn.disabled = !curName || curName === origName;
    }
    const curPw = document.getElementById('fb-current-password')?.value || '';
    const emailInput = document.getElementById('fb-edit-email');
    const emailBtn = document.getElementById('fb-edit-email-btn');
    if (emailInput && emailBtn) {
      const origEmail = (emailInput.dataset.orig ?? currentUser?.email ?? '').trim();
      const curEmail = (emailInput.value || '').trim();
      emailBtn.disabled = !curEmail || curEmail === origEmail || !curPw;
    }
    const newPw = document.getElementById('fb-new-password')?.value || '';
    const pwBtn = document.getElementById('fb-edit-pw-btn');
    if (pwBtn) {
      pwBtn.disabled = !curPw || newPw.length < 6;
    }
  },

  async updateDisplayName() {
    if (!currentUser) return;
    const newName = (document.getElementById('fb-edit-name')?.value || '').trim();
    try {
      await updateProfile(currentUser, { displayName: newName });
      const nameInput = document.getElementById('fb-edit-name');
      if (nameInput) nameInput.dataset.orig = newName;
      updateHeaderAccountUI();
      toast('表示名を変更しました', 'success');
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  },

  async updateUserEmail() {
    if (!currentUser) return;
    const newEmail = (document.getElementById('fb-edit-email')?.value || '').trim();
    const currentPw = document.getElementById('fb-current-password')?.value || '';
    if (!newEmail || !currentPw) {
      toast('新しいメールアドレスと現在のパスワードを入力してください', 'warning');
      return;
    }
    try {
      const cred = EmailAuthProvider.credential(currentUser.email, currentPw);
      await reauthenticateWithCredential(currentUser, cred);
      await verifyBeforeUpdateEmail(currentUser, newEmail);
      toast('確認メールを送信しました。リンクをクリックすると変更が完了します', 'success');
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  },

  async updateUserPassword() {
    if (!currentUser) return;
    const currentPw = document.getElementById('fb-current-password')?.value || '';
    const newPw = document.getElementById('fb-new-password')?.value || '';
    if (!currentPw || newPw.length < 6) {
      toast('現在のパスワードと6文字以上の新しいパスワードを入力してください', 'warning');
      return;
    }
    try {
      const cred = EmailAuthProvider.credential(currentUser.email, currentPw);
      await reauthenticateWithCredential(currentUser, cred);
      await updatePassword(currentUser, newPw);
      const pwEl = document.getElementById('fb-new-password');
      if (pwEl) pwEl.value = '';
      this.syncAccountEditButtons();
      toast('パスワードを変更しました', 'success');
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  },

  async syncNow() {
    if (!currentUser || typeof window.__buildCurrentPayload !== 'function') {
      toast('アカウントにログインするとクラウド同期できます', 'info');
      return;
    }
    const ok = await pushPayloadToFirestore(window.__buildCurrentPayload(), true);
    if (ok) toast('クラウドへ同期しました', 'success');
    else toast('クラウド同期に失敗しました', 'error');
  },

  async recheckSubscription() {
    if (!currentUser || !db) return;
    try {
      const snap = await getDoc(getUserSubscriptionRef(currentUser.uid));
      const data = snap.exists() ? snap.data() : null;
      updateSubscriptionUI(data);
      if (isSubscriptionEntitled(data)) {
        toast('契約状態を確認しました', 'success');
      } else {
        toast('有効なサブスクリプションが確認できませんでした', 'warning');
      }
    } catch (e) {
      toast('契約状態の確認に失敗しました', 'error');
    }
  },

  previewSubscriptionLock(show = true) {
    const lockModal = document.getElementById('modal-subscription-lock');
    document.body.classList.toggle('sub-lock-active', !!show);
    if (lockModal) lockModal.classList.toggle('hidden', !show);
  },

  async logout() {
    if (!auth) return;
    if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; }
    if (unsubscribeSub) { unsubscribeSub(); unsubscribeSub = null; }
    updateSubscriptionUI(null);
    window.__isReadOnlySubscription = false;
    const wasReadOnly = !!window.__isReadOnlySubscription;
    window.__isReadOnlySubscription = false;
    document.body.classList.remove('sub-lock-active', 'sub-readonly-active');
    document.getElementById('sub-readonly-banner')?.classList.add('hidden');
    if (wasReadOnly && typeof window.onReadOnlyModeChanged === 'function') {
      window.onReadOnlyModeChanged();
    }
    document.getElementById('modal-subscription-lock')?.classList.add('hidden');
    await signOut(auth);
    clearTimeout(saveDebounceTimer);
    hasCompletedInitialSync = false;
    currentUser = null;
    lastUploadedJson = '';
    if (typeof window.__clearLocalTodoData === 'function') {
      window.__clearLocalTodoData();
    }
    document.getElementById('modal-settings')?.classList.add('hidden');
    document.body.classList.add('auth-gate-active');
    renderAccountModalState();
    document.getElementById('modal-account')?.classList.remove('hidden');
    toast('ログアウトしました', 'info');
  },

  async deleteAccount() {
    if (!currentUser) return;
    if (!confirm('アカウントとクラウド上のTodoデータを完全に削除します。この操作は元に戻せません。本当によろしいですか？')) {
      return;
    }
    try {
      const providers = (currentUser.providerData || []).map(p => p.providerId);
      if (providers.includes('password')) {
        const pw = document.getElementById('fb-delete-password')?.value || '';
        if (!pw) {
          toast('確認のため現在のパスワードを入力してください', 'warning');
          return;
        }
        const cred = EmailAuthProvider.credential(currentUser.email, pw);
        await reauthenticateWithCredential(currentUser, cred);
      } else if (providers.includes('apple.com')) {
        const appleProvider = new OAuthProvider('apple.com');
        appleProvider.addScope('email');
        appleProvider.addScope('name');
        await reauthenticateWithPopup(currentUser, appleProvider);
      } else if (providers.includes('google.com')) {
        await reauthenticateWithPopup(currentUser, new GoogleAuthProvider());
      }

      if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; }
      if (unsubscribeSub) { unsubscribeSub(); unsubscribeSub = null; }
      try {
        await deleteDoc(getUserSubscriptionRef(currentUser.uid));
      } catch (e) {}
      try {
        await deleteDoc(getUserDocRef(currentUser.uid));
      } catch (e) {}
      await deleteUser(currentUser);
      clearTimeout(saveDebounceTimer);
      hasCompletedInitialSync = false;
      currentUser = null;
      lastUploadedJson = '';
      if (typeof window.__clearLocalTodoData === 'function') {
        window.__clearLocalTodoData();
      }
      document.getElementById('modal-settings')?.classList.add('hidden');
      document.body.classList.add('auth-gate-active');
      renderAccountModalState();
      document.getElementById('modal-account')?.classList.remove('hidden');
      toast('アカウントとデータを削除しました', 'info');
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  }
};

async function initFirebaseBridge() {
  if (IS_DEMO_MODE) {
    document.body.classList.remove('auth-gate-active');
    document.getElementById('modal-account')?.classList.add('hidden');
    const label = document.getElementById('sync-status-label');
    const dot = document.getElementById('sync-dot');
    if (label) label.textContent = '体験デモ';
    if (dot) dot.style.background = '#34c759';
    const acctLabel = document.getElementById('header-account-label');
    if (acctLabel) acctLabel.textContent = 'デモ';
    renderAccountModalState();
    return;
  }
  const cfg = await resolveFirebaseConfig();
  if (!cfg || !cfg.apiKey || !cfg.projectId) {
    document.body.classList.remove('auth-gate-active');
    renderAccountModalState();
    return;
  }
  try {
    app = initializeApp(cfg);
    auth = getAuth(app);
    db = getFirestore(app);

    onAuthStateChanged(auth, async (user) => {
      if (user) {
        const isPasswordProvider = (user.providerData || []).some(p => p.providerId === 'password');
        if (isPasswordProvider && !user.emailVerified) {
          currentUser = null;
          updateHeaderAccountUI();
          await signOut(auth);
          return;
        }
      }
      currentUser = user || null;
      updateHeaderAccountUI();
      if (user) {
        document.body.classList.remove('auth-gate-active');
        document.getElementById('modal-account')?.classList.add('hidden');
        await startSubscriptionSync(user);
        await startFirestoreSync(user);
      } else {
        clearTimeout(saveDebounceTimer);
        hasCompletedInitialSync = false;
        if (unsubscribeDoc) {
          unsubscribeDoc();
          unsubscribeDoc = null;
        }
        if (unsubscribeSub) {
          unsubscribeSub();
          unsubscribeSub = null;
        }
        updateSubscriptionUI(null);
        document.body.classList.remove('sub-lock-active');
        document.getElementById('modal-subscription-lock')?.classList.add('hidden');
        // 未ログイン時はアプリ画面を隠しログイン画面のみを表示（ログイン必須）
        document.body.classList.add('auth-gate-active');
        document.getElementById('modal-account')?.classList.remove('hidden');
      }
    });
  } catch (e) {
    document.body.classList.remove('auth-gate-active');
    console.error('Firebase init failed:', e);
  }
}

initFirebaseBridge();
