// Before everything: what an older phone's browser lacks (lib/olderBrowsers.ts).
import "./lib/olderBrowsers";
// First of all: every request says which language the page is in, so what the
// server answers can be read by the person (lib/apiLanguage.ts).
import "./lib/apiLanguage";
// Then: a "View school (read only)" tab sends its view token on every API
// call, and nothing it sends can change anything (lib/viewOnly.ts).
import "./lib/viewOnly";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { initI18n } from "./i18n";
import { installTranslateGuard } from "./lib/translateGuard";
import { installSchoolHeader } from "./lib/activeSchool";
import { installFormKeeper } from "./lib/formKeeper";

installTranslateGuard();
installSchoolHeader();
installFormKeeper();

// Load the visitor's language before the first paint so the page never
// flashes in English first. English is bundled, so this is instant for it.
void initI18n().finally(() => {
  createRoot(document.getElementById("root")!).render(<App />);
});
