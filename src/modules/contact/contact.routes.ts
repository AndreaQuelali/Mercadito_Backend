import { Router } from "express";
import { sendContact } from "./contact.controller";

const contactRouter = Router();

contactRouter.post("/", sendContact);

export default contactRouter;
