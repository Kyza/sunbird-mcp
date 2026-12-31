// Entry: the host's only argument is `phoenix`, so it stays a free identifier — never import or
// shadow it. Loading the keys first means the native bridge starts with its real verifier list.
import {
  setBridgePort,
  startBridge,
  stopBridge,
  updateBridgeKeys,
  updateBridgeUser,
} from "./bridge";
import { errorText, loadKeys, setOnKeysChanged } from "./keys";
import { settings } from "./settings";

void settings; // keeps the settings definition in the bundle

phoenix.onUnload(() => {
  stopBridge();
});

setOnKeysChanged(() => updateBridgeKeys());

if (typeof phoenix.onAccountSwitch === "function") {
  phoenix.onAccountSwitch(() => {
    void updateBridgeUser();
  });
}

void (async () => {
  try {
    setBridgePort(Number(settings.port ?? 8787));
    await loadKeys();
    await startBridge();
  } catch (err) {
    phoenix.log.error(`sunbird-mcp: failed to start: ${errorText(err)}`);
  }
})();
