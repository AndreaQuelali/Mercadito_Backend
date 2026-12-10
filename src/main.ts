import express from "express";
import cors from "cors";
import bodyParser from "body-parser";
import router from "./config/server.routes";
import { securityHeaders } from "./config/security";
import { globalRateLimit, authRateLimit } from "./middleware/rateLimit.middleware";
import { prisma } from "./config/prisma";
import { ENV } from "./config/env.config";
import http from "http";
import path from "path";
import { initSocket } from "./config/socket";
import { initMailWorker } from "./tools/mail.tool";
import { initEmbeddingsWorker } from "./tools/embeddingQueue.tool";
import { startUploadCleanup } from "./modules/uploads/uploads.service";
import { installJsonConsole } from "./tools/logger";

// One JSON object per log line in production
if (ENV.NODE_ENV === "production") installJsonConsole();

// A crash that nobody caught must leave a trace in the logs before the process restarts
process.on("unhandledRejection", (reason) => console.error("[process] unhandled rejection", reason));
process.on("uncaughtException", (error) => {
  console.error("[process] uncaught exception", error);
  process.exit(1);
});

async function init() {
    try {
        await prisma.$connect();
        console.log("Database connection established");

        const PORT = ENV.PORT || 3000;
        const app = express();

        // Behind a reverse proxy req.ip is the proxy unless it is trusted (rate limits by IP need the visitor)
        if (ENV.TRUST_PROXY) {
            const hops = Number(ENV.TRUST_PROXY);
            app.set("trust proxy", Number.isInteger(hops) ? hops : ENV.TRUST_PROXY === "true");
        }

        app.use(securityHeaders());
        app.use(globalRateLimit);
        app.use("/auth", authRateLimit);

        // CORS — allow configured origin(s) for browser clients
        app.use(cors({
            origin: ENV.CORS_ORIGIN === "*" ? "*" : ENV.CORS_ORIGIN.split(",").map(o => o.trim()),
            methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allowedHeaders: ["Content-Type", "Authorization", "X-Audio-Duration"],
            credentials: ENV.CORS_ORIGIN !== "*",
        }));

        app.use(bodyParser.json());
        // Local store (dev and tests): the files are served here; in production the bucket or its CDN serves them
        if (ENV.STORAGE_DRIVER === "local") {
            app.use("/uploads", express.static(path.resolve(ENV.LOCAL_UPLOADS_DIR), { maxAge: "365d", immutable: true, index: false }));
        }
        app.use("/", router);

        const server = http.createServer(app);
        initSocket(server);
        console.log("Socket connection established");
        initMailWorker();
        console.log("Mail worker initialized");
        initEmbeddingsWorker();
        startUploadCleanup();

        server.listen(PORT, () => {
            console.log(`Server running on port http://localhost:${PORT}`);
        });
    } catch (error) {
        console.error("Error connecting to the database:", error);
        process.exit(1);
    }
}

init();
