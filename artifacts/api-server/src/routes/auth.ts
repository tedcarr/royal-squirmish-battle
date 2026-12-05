import { Router, type IRouter } from "express";
import { createSession, getSessionByToken, DisplayNameTakenError } from "../lib/multiplayer";

const router: IRouter = Router();

router.post("/login", (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name : "";
  if (!name.trim()) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  try {
    const session = createSession(name);
    res.json({ token: session.token, userId: session.userId, name: session.name });
  } catch (err) {
    if (err instanceof DisplayNameTakenError) {
      res.status(409).json({ error: "That name is already taken — try another." });
      return;
    }
    throw err;
  }
});

router.get("/me", (req, res) => {
  const token = readToken(req);
  const session = getSessionByToken(token);
  if (!session) {
    res.status(401).json({ error: "not signed in" });
    return;
  }
  res.json({ userId: session.userId, name: session.name });
});

export function readToken(req: { headers: Record<string, unknown> }): string | null {
  const h = req.headers["authorization"];
  if (typeof h === "string" && h.startsWith("Bearer ")) {
    return h.slice("Bearer ".length).trim() || null;
  }
  return null;
}

export default router;
