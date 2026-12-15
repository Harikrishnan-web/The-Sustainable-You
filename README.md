# Sustainable You 🌿🐸
**Deployment:** Set up the Vercel server deployment described below before replacing the existing GitHub Pages site.
**Sustainable You** is an interactive, mobile-responsive web application designed to help users track and improve their daily environmental habits. By gamifying eco-friendly choices, users can log daily activities, calculate their carbon footprint, reduce food and water waste, and compete on a live global leaderboard—all while advancing the **United Nations Sustainable Development Goals (SDGs)**.

---

## 🚀 Features & SDG Alignment

Sustainable You breaks down sustainability into actionable, everyday habits mapped directly to specific UN Sustainable Development Goals:

### 1. 🧊 Fridge Rescue
* **SDG Goal 2: Zero Hunger 🌾**
* **SDG Goal 12: Responsible Consumption & Production ♻️**
* **Description:** Track items in your fridge alongside their expiration dates. Log items as eaten or rescued to earn bonus points, or log wasted food to see the impact. Features a smart recipe suggestion engine to help cook aging produce before it spoils.

### 2. 💧 Drop Counter
* **SDG Goal 6: Clean Water & Sanitation 💧**
* **Description:** Monitor and record daily household water consumption with quick-add actions (showers, dishes, laundry, etc.). Compete against the global recommended daily limit ($\le 100\text{ Litres/day}$) and visualize usage history over a 7-day rolling window.

### 3. 🍽️ Carbon Plate
* **SDG Goal 12: Responsible Consumption & Production ♻️**
* **SDG Goal 13: Climate Action 🌍**
* **Description:** Interactive meal builder that calculates total estimated $\text{CO}_2$ equivalent emissions ($\text{kg CO}_2\text{e}$) based on food choices. Provides instant, low-carbon food swap recommendations (e.g., swapping beef for lentils or tofu) to minimize diet-related emissions.

### 4. 🌊 Ocean Cleanup Sorter
* **SDG Goal 14: Life Below Water 🐟**
* **Description:** An arcade-style interactive game where players drag falling waste items into proper disposal bins (Recycle, Compost, Trash) before they pollute the ocean. Earn points based on accuracy and speed.

### 5. 📅 Habit Calendar & 🏆 Global Leaderboard
* **Progress Tracking:** Interactive monthly calendar highlighting days with active habits logged.
* **Real-time Synchronization:** Built on Firebase Authentication and Firestore to save user scores, track daily streaks, and update the live global leaderboard across all devices seamlessly.

---

## 🛠️ Tech Stack

* **Frontend:** Plain HTML5, CSS3 (Mobile-first responsive design with dark mode support), Custom Vanilla JavaScript (ES6+).
* **Backend & Authentication:** A Node.js server function calls Firebase Authentication and Cloud Firestore on each authenticated user's behalf. The browser never receives the Firebase API key.
* **Hosting:** Vercel (static frontend and same-origin server function).

---

## 🔒 Private backend deployment

This branch replaces all Firebase client SDK calls with a same-origin POST endpoint. The API key and session encryption secret are server-only environment variables, never committed, injected into HTML, or returned to browser JavaScript. Existing Firebase user accounts and document paths are preserved. Login sessions are now encrypted, HttpOnly cookies, so users must sign in again on the new domain.

### 1. Prepare the Firebase/Google Cloud project

- Keep the existing Firebase project ID and email/password sign-in enabled.
- Create a **new**, dedicated API key in Google Cloud Console → APIs & Services → Credentials. Restrict its allowed APIs to Identity Toolkit API and Secure Token Service (Firebase Authentication). Verify these restrictions against the Firebase Console and successful staging sign-ins, including token refresh. Do not reuse the old browser-restricted key for this server.
- Review existing Firestore Security Rules: authenticated users should be permitted to read/write only their own `users/{uid}` and own `board/{uid}` document; authenticated leaderboard queries must be permitted under `board`. This server uses user ID tokens, not admin credentials, so Firestore rules still apply. Do not replace your rules without testing.
- Do not delete the old key yet if the current GitHub Pages site is still serving users.

### 2. Deploy to Vercel

- Import this GitHub repository into Vercel as a new project; deploy the private backend branch first for testing.
- Configure the project as Other (no frontend framework); the committed Vercel settings build only the static HTML into `public/` and deploy `api/backend.js` as a Node function.
- In Vercel Project Settings → Environment Variables, set:
  - `FIREBASE_API_KEY`: the new dedicated key (mark sensitive).
  - `FIREBASE_PROJECT_ID`: `the-sustainable-you`.
  - `SESSION_SECRET`: a newly generated 32-byte random secret encoded as 64 hexadecimal characters (mark sensitive); generate locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
- Add variables to the environments you deploy to, then redeploy. Never share either secret in a commit, build log, browser variable, screenshot, or chat.
- Test account creation, existing login, cross-device sync, ranking, refresh and logout. Configure Vercel Firewall rate limiting for POST requests to `/api/backend`, especially before allowing unrestricted signups; monitor Firebase quotas and billing. The backend validates inputs and enforces same-origin requests but does not implement distributed rate limiting.

### 3. Final cutover

Once the new Vercel site works, update the production branch/deployment, disable or replace the old GitHub Pages deployment, and revoke the old key in Google Cloud Console. Git history and existing clones may still contain the old key, so revocation is essential; rewriting history cannot erase copies already made. Do not rotate the new server key into the Git repository. The old key is not required by this branch.

### Local verification

Run `npm test` for mocked security and API tests, and `npm run build` to produce the public HTML. To test live Firebase locally, configure the environment variables in a local ignored .env file and use `vercel dev` (install the Vercel CLI if needed). The mock tests do not contact Firebase and cannot verify live Firestore rules or Google Cloud API restrictions.

**Note:** Firebase keys intended for client-only Firebase usage are normally public project identifiers. This backend takes the extra step of removing the key from the client entirely. Protect private data with database rules, credentials, and quota limits in addition to key privacy. The leaderboard score is derived from submitted activity records but this is not a fully anti-cheat system.
