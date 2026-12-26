import "./index.css";
import { loadLanguage, savedLanguage } from "./i18n";

// The language first, then the app: so a text may be read anywhere, also in a constant at the top of a file, and
// nothing is shown in another language for a moment.
void loadLanguage(savedLanguage()).then(() => import("./start"));
