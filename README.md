# Mobile-Based Opportunity Alert System

Flutter student app + Node/Express server + MySQL, push alerts via Firebase Cloud Messaging, SMS fallback via Africa's Talking.

## Run the server
1. `mysql -u root -p < server/schema.sql`
2. `cd server && cp .env.example .env` (set JWT_SECRET, DB_*, optional Firebase and Africa's Talking keys) then `npm install && npm start`
3. Register a user (app or `POST /api/auth/register`), then make them staff:
   `UPDATE users SET role='admin' WHERE email='you@kiu.ac.ug';`
4. Open `http://localhost:3000/admin.html` to post, approve and view stats.

## Run the app
`cd app && flutter create . && flutter pub get && flutter run`
(`flutter create .` generates the Android/iOS folders and keeps lib/ and pubspec.yaml.)
Edit `api` at the top of `lib/main.dart` to your server URL. For push, add your Firebase `google-services.json` to `android/app`.

## Requirements covered
| Req | Where |
|---|---|
| FR1 registration with email/phone, profile (faculty, programme, year, interests) | `/api/auth/register`, `/api/me` |
| FR3 personalised feed, search, bookmark, mark applied | `/api/feed`, `FeedPage` |
| FR4 offline reading of last feed | `SharedPreferences` cache in `FeedPage.load` |
| FR5 officer posting, partner submissions stay Pending | `/api/admin/listings`, `/api/partner/listings` |
| FR6-FR7 verification and Published → Closing Soon → Expired | approve/reject routes + 10-minute cron |
| FR8 roles (student, officer, admin), hashed passwords | `auth()` middleware, bcrypt |
| FR9 matching on faculty, level, interests | `approve()` in `index.js` |
| FR10 push, SMS fallback, deadline reminders | `notify.js` + cron |
| FR11 every delivery attempt logged | `notification_log` table |
| Table 4.4 metrics | `/api/admin/stats` (Stats tab) |

Partners submit with `POST /api/partner/listings` (title, category, deadline, partner_contact...). Passwords are bcrypt-hashed; use HTTPS in production.
