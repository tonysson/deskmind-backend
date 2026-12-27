import { Router } from "express";
import type { createAuthController } from "../controllers/auth-controller.js";

export function authRoutes(controller: ReturnType<typeof createAuthController>) {
  const router = Router();
  router.get("/login", controller.login);
  router.get("/callback", controller.callback);
  router.post("/logout", controller.logout);
  return router;
}