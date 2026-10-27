import { routeConfig } from "puppy/server";

import { uploadRouter } from "../upload";

export default defineEventHandler(() => routeConfig(uploadRouter));
