import { Router } from "express";
import { validateSesionUser } from "../../middleware/userSesion.middleware";
import { uploadImage, uploadRateLimit } from "./uploads.controller";

const uploadRouter = Router();

// Authenticated — multipart field "file": JPG, PNG or WebP up to 5 MB
uploadRouter.post("/image", validateSesionUser, uploadRateLimit, uploadImage);

export default uploadRouter;
