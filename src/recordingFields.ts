import { createContext } from "react";
import type { RecordingFields } from "./types";

export const RecordingFieldsContext = createContext<RecordingFields>({});
