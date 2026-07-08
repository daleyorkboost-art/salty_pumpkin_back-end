# Salty Pumpkin Backend

This is the standalone backend API for Salty Pumpkin. It provides:
- Authentication (JWT, Firebase, OTP)
- Product & order management
- Payment processing (Razorpay)
- Shipment integration (Delhivery)
- Admin panel APIs

## Deployment on Hostinger / VPS

1. Upload the `backend/` folder to your server.
2. Run `npm install` (only backend dependencies).
3. Create a `.env` file with all required variables (see `.env.example`).
4. Set the `CORS_ORIGIN` environment variable to your frontend URL (e.g., `https://www.saltypumpkin.in`).
5. Start the server: `npm start` (or use PM2 with `ecosystem.config.js`).

## API Base URL

Your frontend must call this backend at its public URL. Set `VITE_API_BASE_URL` in the frontend build to point to this backend.

## Persistent Data

The `data/` folder (or the path defined by `DATA_DIR`) stores all JSON files. Ensure it is writable and backed up regularly.

## Security

- All secrets must be set via environment variables.
- `SECRET_ENCRYPTION_KEY` is required to save any sensitive setting (Razorpay secret, SMTP password, etc.) through the admin panel.
- Use strong, unique secrets for production.
