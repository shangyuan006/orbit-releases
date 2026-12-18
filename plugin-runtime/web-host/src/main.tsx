import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createWebMessageChannelTransport, OrbitRuntimeBridge } from "./bridge-client";
import { PluginRuntimeManager } from "./plugin-registry";
import { OrbitPluginRuntimeRoot } from "./runtime-app";
import { SlotCollectorStore } from "./slot-emitter";

function ProductionRuntimeApp() {
  const [{ bridge, manager, collector }] = useState(() => {
    const b = new OrbitRuntimeBridge(createWebMessageChannelTransport());
    const m = new PluginRuntimeManager(b);
    const c = new SlotCollectorStore();
    b.onCommandInvoke = (msg) => {
      if (msg.type === "host.invokeSlashCommand") {
        m.invokeSlashCommand(msg.serverId, msg.pluginId, msg.commandName, msg.args, {
          workspaceId: msg.workspaceId,
          agentId: msg.agentId,
        });
      } else {
        m.invokeCommandCenterItem(msg.serverId, msg.pluginId, msg.itemId, {
          workspaceId: msg.workspaceId,
          agentId: msg.agentId,
        });
      }
    };
    return { bridge: b, manager: m, collector: c };
  });

  useEffect(() => {
    bridge.notifyReady();
  }, [bridge]);

  return <OrbitPluginRuntimeRoot bridge={bridge} manager={manager} collector={collector} />;
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ProductionRuntimeApp />);
}
