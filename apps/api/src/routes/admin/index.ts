// Admin CRUD router — mounted at /api/admin.
// Sub-routers are added by the CRUD conversion batches (content,
// directory, releases, ventures, ...). Every route under here must
// call requireAuth (see lib/admin-auth) — there is no middleware
// cookie-presence check in Hono.
import { Hono } from "hono";
import {
  requireAdminRole,
  requireMediaRole,
} from "../../lib/admin-auth";
import contentRoutes from "./content";
import directoryRoutes from "./directory";
import educationRoutes from "./education";
import experienceRoutes from "./experience";
import releasesRoutes from "./releases";
import venturesRoutes from "./ventures";
import settingsRoutes from "./settings";
import homepageRoutes from "./homepage";
import usersRoutes from "./users";
import revisionsRoutes from "./revisions";
import financeRoutes from "./finance";
import leadsRoutes from "./leads";
import proposalsRoutes from "./proposals";
import abandonedRoutes from "./abandoned";
import analyticsRoutes from "./analytics";
import searchRoutes from "./search";
import workflowsRoutes from "./workflows";
import cronRoutes from "./cron";
import mediaRoutes from "./media";
import productsRoutes from "./products";
import freelanceRoutes from "./freelance";
import entityTagsRoutes from "./entity-tags";
import entityTechnologiesRoutes from "./entity-technologies";
import profileRoutes from "./profile";
import faqsRoutes from "./faqs";
import timelineRoutes from "./timeline";
import contentTaxonomyRoutes from "./content-taxonomy";
import seoRoutes from "./seo";
import portalRoutes from "./portal";
import backupsRoutes from "./backups";

type Env = {
  Bindings: {
    DATABASE_URL?: string;
    BETTER_AUTH_SECRET?: string;
  };
};

const app = new Hono<Env>();

// Role gate (B-C1/B-H2): a session alone is NOT enough. Every admin
// route below requires an active internal user holding admin /
// super_admin — a self-registered account has a `users` row but no
// roles, so it gets 403 everywhere. Verified Hono semantics: middleware
// registered here (before the app.route() mounts) applies to the
// mounted sub-routers, and c.req.path is the full request path.
// Exclusions (deliberate, each with its own gate or none needed):
// - /cron/*: x-cron-secret gate, no session (also called by the Worker
//   scheduled handler) — untouched.
// - POST /abandoned: public lead capture, intentionally unauthenticated.
// - GET / (admin root): trivial fingerprint endpoint, left as-is (B-L10).
// - /media/*: keeps the media_manager role (upload/download handlers
//   already gate to it).
app.use(async (c, next) => {
  const path = c.req.path.replace(/\/$/, "") || "/";
  if (path.startsWith("/api/admin/cron/")) return next();
  if (path === "/api/admin/abandoned" && c.req.method === "POST") {
    return next();
  }
  if (path === "/api/admin") return next();
  if (path === "/api/admin/media" || path.startsWith("/api/admin/media/")) {
    return requireMediaRole(c, next);
  }
  return requireAdminRole(c, next);
});

app.get("/", (c) => c.json({ ok: true, service: "portfolio-v3-api-admin" }));

app.route("/content", contentRoutes);
app.route("/directory", directoryRoutes);
app.route("/education", educationRoutes);
app.route("/experience", experienceRoutes);
app.route("/releases", releasesRoutes);
app.route("/ventures", venturesRoutes);
app.route("/settings", settingsRoutes);
app.route("/homepage", homepageRoutes);
app.route("/", usersRoutes);
app.route("/", revisionsRoutes);
app.route("/finance", financeRoutes);
app.route("/leads", leadsRoutes);
app.route("/proposals", proposalsRoutes);
app.route("/abandoned", abandonedRoutes);
app.route("/analytics", analyticsRoutes);
app.route("/", searchRoutes);
app.route("/workflows", workflowsRoutes);
app.route("/cron", cronRoutes);
app.route("/media", mediaRoutes);
app.route("/products", productsRoutes);
app.route("/freelance", freelanceRoutes);
app.route("/entity-tags", entityTagsRoutes);
app.route("/entity-technologies", entityTechnologiesRoutes);
app.route("/profile", profileRoutes);
app.route("/faqs", faqsRoutes);
app.route("/timeline-events", timelineRoutes);
app.route("/content-taxonomy", contentTaxonomyRoutes);
app.route("/seo", seoRoutes);
app.route("/portal", portalRoutes);
app.route("/backups", backupsRoutes);

export default app;
