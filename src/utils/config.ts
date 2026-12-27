import dotenv from 'dotenv';

dotenv.config();

const minutes = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

const config = {
    port: process.env.PORT || 4001,
    env: process.env.NODE_ENV || 'development',
    jwt: process.env.JWT_SECRET || "",
    refreshToken: process.env.REFRESH_TOKEN_SECRET || "",
    accessToken: process.env.ACCESS_TOKEN_SECRET || "",
    verificationToken: process.env.VERIFICATION_TOKEN_SECRET || "",
    // Address of the website, used in the links we email (verification link). Set WEBSITE_URL in development.
    websiteURL: (process.env.WEBSITE_URL || "https://oddsplug.com").replace(/\/+$/, ""),
    stmp:[
        {
            password: process.env.STMP_PASSWORD_0 || "",
            email: process.env.STMP_EMAIL_0 || ""
        },
        {
            password: process.env.STMP_PASSWORD_1 || "",
            email: process.env.STMP_EMAIL_1 || ""
        }
    ],
    db: {
        type: process.env.DB_TYPE || "",
        connectionString: process.env.MONGO_URI || ""
    },
    vapid: {
        public: process.env.VAPID_PUBLIC_KEY || "",
        private: process.env.VAPID_PRIVATE_KEY || ""
    },
    // Active arbitrages no scan has touched for this long are expired by the stale job
    arbStale: {
        prematchMinutes: minutes(process.env.ARB_STALE_PREMATCH_MINUTES, 30),
        liveMinutes: minutes(process.env.ARB_STALE_LIVE_MINUTES, 3),
    },
    // Secret the scanner sends in the `robot` cookie. Set BOT_COOKIE_SECRET in .env (for example: openssl rand -hex 32)
    botCookieSecret: process.env.BOT_COOKIE_SECRET || "",
    // OAuth client id used for "Continue with Google" (the same client id the website uses, it is public)
    googleClientId: process.env.GOOGLE_CLIENT_ID || process.env.AUTH_GOOGLE_ID || "",
    // Public address of this API (for the Telegram webhook). Set API_PUBLIC_URL in development.
    apiPublicURL: (process.env.API_PUBLIC_URL || "https://api.oddsplug.com").replace(/\/+$/, ""),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
    telegramAlertBot: process.env.TELEGRAM_ODDSPLUGALERT_BOT_TOKEN || "",
    telegramCEOChatID: process.env.TELEGRAM_CEO_CHAT_ID || "",
    rabbitMQURL: process.env.RABBITMQ_URL || "",
    mongoWebURL: process.env.MONGO_URI || "",
    mongoEngineURL: process.env.MONGO_ENGINE_URI || "",
    
    
}
// export default config;

export default config; 
