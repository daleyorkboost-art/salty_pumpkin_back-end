# Salty Pumpkin Backend

Production-ready, modular Node.js backend for the Salty Pumpkin e‑commerce platform.

## Features

- **Authentication** – JWT, Firebase (ID tokens), Email/Password, OTP via Email (SMTP) and SMS (MSG91)
- **Product Management** – CRUD operations, bulk import (JSON/CSV/Excel), image uploads
- **Order Management** – Quotes, order placement, stock management, tracking, cancellation/exchange requests
- **Payments** – Razorpay integration (order creation, verification, webhooks, refunds)
- **Shipping** – Delhivery integration (serviceability, rate calculation, shipment creation, tracking sync)
- **Admin Dashboard** – Settings management, customer view, order overview, analytics
- **Security** – Helmet, CORS, rate limiting, encrypted secrets, scrypt password hashing, constant‑time comparisons
- **Persistence** – JSON file storage (with optional MongoDB support via environment variable)
- **Logging** – Winston with file & console transports

## Tech Stack

- Node.js (>=18)
- Express.js
- Firebase Admin SDK
- Razorpay API
- Delhivery API
- MSG91 API
- Nodemailer (SMTP)
- JWT, Joi, Multer, PDFKit, XLSX

## Folder Structure
salty-pumpkin-backend/
├── lib/ # Legacy helpers (store, delhivery)
├── src/
│ ├── config/ # Configuration modules
│ ├── controllers/ # Business logic
│ ├── middleware/ # Express middleware
│ ├── routes/ # Route definitions
│ ├── services/ # External API clients
│ ├── utils/ # Pure helper functions
│ ├── validators/ # Joi schemas
│ └── index.js # App entry
├── public/uploads/ # Uploaded images
├── data/ # JSON storage
├── logs/ # Application logs
├── .env # Environment variables
├── ecosystem.config.js # PM2 config
├── package.json
└── README.md


## Installation

1. Clone the repository.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in all required values (secrets, credentials).
4. Ensure `data/` and `logs/` directories are writable.
5. Start the server:
   - Development: `npm run dev`
   - Production: `npm start` (or use PM2: `npm run pm2:start`)

## Configuration

All settings are managed via environment variables and the admin panel (encrypted storage).  
See `.env.example` for a complete list of variables.

## API Documentation

The API is self-documented via the admin panel. For programmatic access, refer to the route files in `src/routes/` or the source code.

## Deployment

- **Hostinger / VPS**: Upload the backend folder, install dependencies, configure `.env`, and start with PM2.
- **CORS**: Set `CORS_ORIGIN` to your frontend domain(s).
- **Persistence**: JSON files are stored in `DATA_DIR`; ensure it is backed up regularly.
- **Logging**: Logs are written to `LOG_DIR`; rotate them using system tools.

## Testing

Run `npm test` (requires Jest; tests are in `src/tests/`).

## License

ISC