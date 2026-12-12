# Firebase ＋ Vercel 移行セットアップ手順書

## 1. Firebase プロジェクトの作成と設定
1. [Firebase Console](https://console.firebase.google.com/) で新しいプロジェクトを作成します。
2. **Authentication（認証）を有効化**:
   - 左メニュー **構築 ＞ Authentication ＞ 始める**
   - **Sign-in method** タブで以下2つを有効にします:
     - **メール / パスワード**（有効化）
     - **Google**（有効化し、サポートメールを選択して保存）
3. **Cloud Firestore を作成**:
   - 左メニュー **構築 ＞ Firestore Database ＞ データベースの作成**（ロケーション: `asia-northeast1` 東京推奨）
   - **ルール** タブを開き、`todo-vercel/firestore.rules` の内容を貼り付けて **公開** します:
     ```
     rules_version = '2';
     service cloud.firestore {
       match /databases/{database}/documents {
         match /users/{userId}/{document=**} {
           allow read, write: if request.auth != null && request.auth.uid == userId;
         }
       }
     }
     ```
4. **ウェブアプリの登録**:
   - **プロジェクトの設定（歯車）＞ 全般 ＞ マイアプリ** から `</>`（ウェブ）アプリを追加します。
   - 表示される `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId` を控えます。

---

## 2. Vercel へのデプロイ
1. `todo-vercel` フォルダを GitHub へプッシュ（または Vercel CLI `npx vercel`）して Vercel にデプロイします。
2. Vercel プロジェクトの **Settings ＞ Environment Variables** に以下を設定します（または `firebase-config.js` へ直接記入でも可）:
   - `FIREBASE_API_KEY`
   - `FIREBASE_AUTH_DOMAIN`（例: `your-project.firebaseapp.com`）
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_STORAGE_BUCKET`
   - `FIREBASE_MESSAGING_SENDER_ID`
   - `FIREBASE_APP_ID`
3. デプロイ完了後、発行されたドメイン（例: `your-todo.vercel.app`）をコピーし、Firebase Console の **Authentication ＞ Settings ＞ 承認済みドメイン** に追加します。

---

## 3. iPhoneアプリ（MyApp）への組み込み（ユーザー側の設定は一切不要）
1. Xcode プロジェクトに `MyApp/` 内の **全7ファイル**（`FirebaseService.swift` を含む）を追加・上書きします。
   - ※ 外部SDK（SPM / CocoaPods）の導入は不要です。
2. ビルド前に **`MyApp/FirebaseService.swift`** の先頭にある `AppBackendConfig` へ、手順2で発行された Vercel のURLを1行だけ記入します（APIキーとProject IDは空欄のままでもVercelの `/api/config` から自動取得されます。直接記入しても構いません）:
   ```swift
   enum AppBackendConfig {
       static let defaultVercelAppUrl = "https://your-todo.vercel.app"
       static let defaultFirebaseApiKey = ""
       static let defaultFirebaseProjectId = ""
   }
   ```
3. これだけでビルド後のアプリでは **接続設定欄が自動的に非表示** になり、ユーザーは右上の人型アイコンから **「Googleでログイン / 登録」** または **「メールアドレス＋パスワード」** でログインするだけで、Web版とiPhoneアプリのTodoが自動同期されます。
