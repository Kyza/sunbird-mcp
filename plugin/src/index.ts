// Entry: the host's only argument is `phoenix`, so it stays a free identifier — never import or
// shadow it. settings.ts is reached through chain.ts, so the schema exists before the first report.
import { start } from "./chain";

start();
