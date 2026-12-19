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

let app = null;
let auth = null;
let db = null;
let currentUser = null;
let unsubscribeDoc = null;
let saveDebounceTimer = null;
let lastUploadedJson = '';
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
  return cfg;
}

function getUserDocRef(uid) {
  return doc(db, 'users', uid, 'data', 'todoCanvas');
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
  const closeBtn = document.getElementById('fb-modal-close-btn');
  if (!guestPanel || !memberPanel) return;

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
    const providerLabel = providers.includes('apple.com')
      ? (isPasswordUser ? 'Apple ＋ メール' : 'Appleアカウント')
      : (providers.includes('google.com')
          ? (isPasswordUser ? 'Google ＋ メール' : 'Googleアカウント')
          : 'メールアドレス');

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

function applyRemotePayload(payloadStr) {
  if (!payloadStr || payloadStr === lastUploadedJson) return;
  try {
    const parsed = JSON.parse(payloadStr);
    if (!parsed || !Array.isArray(parsed.items)) return;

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
  const ref = getUserDocRef(user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data()?.payloadJson) {
      applyRemotePayload(snap.data().payloadJson);
    } else if (typeof window.__buildCurrentPayload === 'function') {
      // 初回ログイン時はローカルのTodoデータをFirestoreへ初期保存
      const initialPayload = window.__buildCurrentPayload();
      const jsonStr = JSON.stringify(initialPayload);
      lastUploadedJson = jsonStr;
      await setDoc(ref, {
        payloadJson: jsonStr,
        lastModified: new Date().toISOString()
      }, { merge: true });
      toast('ローカルデータをクラウドへ初期同期しました', 'success');
    }
  } catch (e) {
    console.error('Initial sync error:', e);
    toast('クラウド読込エラーが発生しました', 'error');
  }

  unsubscribeDoc = onSnapshot(ref, (snap) => {
    if (snap.exists() && snap.data()?.payloadJson) {
      applyRemotePayload(snap.data().payloadJson);
    }
  }, (err) => {
    console.error('Firestore onSnapshot error:', err);
  });
}

async function pushPayloadToFirestore(payloadObj, immediate = false) {
  if (!currentUser || !db) return false;
  const jsonStr = JSON.stringify(payloadObj);
  if (jsonStr === lastUploadedJson && !immediate) return true;

  const execSave = async () => {
    try {
      lastUploadedJson = jsonStr;
      await setDoc(getUserDocRef(currentUser.uid), {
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

  switchAuthTab(tab) {
    authModeTab = tab;
    const btnLogin = document.getElementById('fb-tab-login');
    const btnSignup = document.getElementById('fb-tab-signup');
    const nameWrap = document.getElementById('fb-signup-name-wrap');
    const submitBtn = document.getElementById('fb-email-submit-btn');
    const resetBtn = document.getElementById('fb-reset-pw-btn');

    btnLogin?.classList.toggle('active', tab === 'login');
    btnSignup?.classList.toggle('active', tab === 'signup');
    if (tab === 'signup') {
      nameWrap?.classList.remove('hidden');
      if (submitBtn) submitBtn.textContent = 'アカウントを作成';
      resetBtn?.classList.add('hidden');
    } else {
      nameWrap?.classList.add('hidden');
      if (submitBtn) submitBtn.textContent = 'メールでログイン';
      resetBtn?.classList.remove('hidden');
    }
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
    if (!auth) { toast('サーバー設定が未完了です', 'warning'); return; }
    try {
      const provider = new OAuthProvider('apple.com');
      provider.addScope('email');
      provider.addScope('name');
      provider.setCustomParameters({ locale: 'ja' });
      await signInWithPopup(auth, provider);
      toast('Appleアカウントでログインしました', 'success');
      this.closeModal();
    } catch (e) {
      if (e?.code === 'auth/popup-closed-by-user' || e?.code === 'auth/cancelled-popup-request') return;
      toast(friendlyAuthError(e), 'error');
    }
  },

  async loginWithGoogle() {
    if (!auth) { toast('サーバー設定が未完了です', 'warning'); return; }
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
      toast('Googleアカウントでログインしました', 'success');
      this.closeModal();
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  },

  async submitEmailAuth() {
    if (!auth) { toast('サーバー設定が未完了です', 'warning'); return; }
    const email = (document.getElementById('fb-auth-email')?.value || '').trim();
    const pw = document.getElementById('fb-auth-password')?.value || '';
    const displayName = (document.getElementById('fb-auth-name')?.value || '').trim();
    if (!email || !pw) {
      toast('メールアドレスとパスワードを入力してください', 'warning');
      return;
    }
    try {
      if (authModeTab === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, email, pw);
        if (displayName) {
          await updateProfile(cred.user, { displayName });
        }
        toast('アカウントを作成しました', 'success');
      } else {
        await signInWithEmailAndPassword(auth, email, pw);
        toast('ログインしました', 'success');
      }
      this.closeModal();
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
    }
  },

  async sendPasswordReset() {
    if (!auth) return;
    const email = (document.getElementById('fb-auth-email')?.value || '').trim();
    if (!email) {
      toast('パスワード再設定メールを送るメールアドレスを入力してください', 'warning');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      toast('パスワード再設定メールを送信しました', 'success');
    } catch (e) {
      toast(friendlyAuthError(e), 'error');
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

  async logout() {
    if (!auth) return;
    if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; }
    await signOut(auth);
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
      } else if (providers.includes('google.com')) {
        await reauthenticateWithPopup(currentUser, new GoogleAuthProvider());
      } else if (providers.includes('apple.com')) {
        await reauthenticateWithPopup(currentUser, new OAuthProvider('apple.com'));
      }

      if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; }
      try {
        await deleteDoc(getUserDocRef(currentUser.uid));
      } catch (e) {}
      await deleteUser(currentUser);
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
      currentUser = user || null;
      updateHeaderAccountUI();
      if (user) {
        document.body.classList.remove('auth-gate-active');
        document.getElementById('modal-account')?.classList.add('hidden');
        await startFirestoreSync(user);
      } else {
        if (unsubscribeDoc) {
          unsubscribeDoc();
          unsubscribeDoc = null;
        }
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
