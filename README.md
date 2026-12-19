# DriveTech Lanka - Job Cards

Static web app (HTML, CSS, JS) with Firebase Authentication and Firestore. Hosted on GitHub Pages.

## Setup
1. Firebase console: create a project. Turn on Authentication > Email/Password, and create Firestore Database.
2. Add a Web app in Project settings and paste its config into `js/firebase-config.js`.
3. Firestore > Rules: paste the contents of `firestore.rules` and publish.
4. Authentication > Users: add one user (email + password) for each staff member. Use lower-case emails.
5. Admins: Firestore > Data > start collection `admins`; add a document whose ID is the admin's login email (lower case), with any field (for example `role` = `admin`). Admins can edit saved job cards, delete, see commission and Reports. Other staff can create job cards and change status only.
6. Authentication > Settings > Authorized domains: add the GitHub Pages domain (and the custom domain if used).
7. Push to GitHub and turn on Pages (branch `main`, root folder).
