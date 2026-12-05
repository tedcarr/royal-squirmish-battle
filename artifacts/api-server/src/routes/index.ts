import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import lobbyRouter from "./lobby";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/lobby", lobbyRouter);

export default router;
