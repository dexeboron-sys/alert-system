CREATE DATABASE IF NOT EXISTS opportunity_alerts;
USE opportunity_alerts;

CREATE TABLE users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(120) UNIQUE NULL,
  phone VARCHAR(20) UNIQUE NULL,              -- international format, e.g. +2567xxxxxxxx
  password_hash VARCHAR(100) NOT NULL,
  role ENUM('student','officer','admin') NOT NULL DEFAULT 'student',
  faculty VARCHAR(100), programme VARCHAR(100), year_of_study TINYINT,
  interests VARCHAR(200),                     -- e.g. "scholarship,internship"
  alert_channel ENUM('push','sms') NOT NULL DEFAULT 'push',
  fcm_token VARCHAR(255),
  prefs_changed_at DATETIME NULL,
  last_active DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE listings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  organisation VARCHAR(150),
  category ENUM('scholarship','grant','internship','job') NOT NULL,
  description TEXT, apply_url VARCHAR(300),
  deadline DATETIME NOT NULL,
  eligible_faculty VARCHAR(100) NULL,         -- NULL = all faculties
  eligible_level TINYINT NULL,                -- NULL = all years
  source ENUM('internal','partner') NOT NULL DEFAULT 'internal',
  partner_contact VARCHAR(150),
  status ENUM('Pending','Published','Closing Soon','Expired','Rejected') NOT NULL DEFAULT 'Pending',
  approved_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE alerts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL, listing_id INT NOT NULL,
  bookmarked BOOL DEFAULT 0, applied BOOL DEFAULT 0, reminded BOOL DEFAULT 0,
  delivered_via ENUM('push','sms') NULL, delivered_at DATETIME NULL, opened_at DATETIME NULL,
  UNIQUE (student_id, listing_id),
  FOREIGN KEY (student_id) REFERENCES users(id), FOREIGN KEY (listing_id) REFERENCES listings(id)
);

CREATE TABLE notification_log (            -- every delivery attempt (FR11)
  id INT AUTO_INCREMENT PRIMARY KEY,
  alert_id INT NOT NULL, kind ENUM('new','reminder') NOT NULL,
  channel ENUM('push','sms') NOT NULL, success BOOL NOT NULL, error VARCHAR(255),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
-- Create the first admin after registering: UPDATE users SET role='admin' WHERE email='you@kiu.ac.ug';
