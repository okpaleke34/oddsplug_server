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
    // The SNS topic that carries SES bounce and complaint reports to POST /v1/email/ses-events.
    // Only messages from this topic are accepted. Not a secret.
    sesEventsTopicArn: process.env.SES_EVENTS_TOPIC_ARN || "arn:aws:sns:eu-north-1:018429907169:ses-events",
    // The broadcast whose subject and body are the welcome email (edited on the admin email page)
    welcomeBroadcastId: process.env.WELCOME_BROADCAST_ID || "699da19a17c3c39481ce7935",
    // Accounts made before this date (and not verified) may use the app until 7 days after it, then must verify
    emailVerificationStart: process.env.EMAIL_VERIFICATION_START || "2026-12-29T00:00:00Z",
    mongoWebURL: process.env.MONGO_URI || "",
    mongoEngineURL: process.env.MONGO_ENGINE_URI || "",
    // Paystack, server only (never NEXT_PUBLIC_). Without it payments/start refuses before anyone pays.
    paystack: {
        secretKey: process.env.PAYSTACK_SECRET_KEY || "",
        baseURL: (process.env.PAYSTACK_BASE_URL || "https://api.paystack.co").replace(/\/+$/, ""), // changed only for tests
        // currencies our Paystack account takes (all counted in hundredths: 100 kobo = 1 naira)
        currencies: (process.env.PAYSTACK_CURRENCIES || "NGN,GHS,KES,ZAR,USD").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean),
        // a test key (sk_test_) works only with MongoDB on this computer, or on these hosts (test containers, comma separated)
        testDbHosts: (process.env.PAYSTACK_TEST_DB_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
    },
    // The payment re-check job: on in production; elsewhere only with PAYMENT_CHECK_JOB=on (tests, the local Paystack test)
    paymentCheckJob: process.env.NODE_ENV === "production" || process.env.PAYMENT_CHECK_JOB === "on",
    // Old subscribe pages (opened before the payment check was deployed): accepted until 7 days after this
    // date (ISO, e.g. 2027-01-05). Not set = off.
    legacySubscribeFrom: process.env.LEGACY_SUBSCRIBE_FROM || "",
    
    
}
// export default config;

export default config; 
