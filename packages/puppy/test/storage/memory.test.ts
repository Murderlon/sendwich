import { memoryStorage } from "puppy/storage/memory";

import { storageConformance } from "./conformance.js";

storageConformance("memoryStorage", () => memoryStorage());
