import helmet from "helmet";
import { ENV } from "./env.config";

/**
 * Security headers of the API (SPEC 23). The API only returns JSON, so scripts and framing are
 * refused outright; the docs page (ENABLE_DOCS) needs inline scripts and keeps the helmet defaults off.
 * Cross-origin resource policy stays open because the web app on another domain loads the images.
 */
export const securityHeaders = () =>
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: ENV.ENABLE_DOCS
      ? false
      : { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
