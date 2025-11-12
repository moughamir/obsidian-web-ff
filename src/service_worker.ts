import browser from "webextension-polyfill";
import { getLocalSettings, getSyncSettings } from "./utils";
import { _obsidianRequest, _getUrlMentions } from "./utils/private_requests";
import {
  BackgroundRequest,
  LogEntry,
  ExtensionLocalSettings,
  ObsidianResponse,
  ObsidianResponseError,
  ExtensionSyncSettings,
} from "./types";
import { MaximumErrorLogLength } from "./constants";

const logEntries: LogEntry[] = [];

function log(errorLogItem: Partial<LogEntry>): number {
  console[errorLogItem.level ?? "log"](
    errorLogItem.message ?? "",
    errorLogItem.data
  );

  if (
    logEntries.push({
      date: new Date().toISOString(),
      level: errorLogItem.level ?? "log",
      message: errorLogItem.message ?? "",
      data: errorLogItem.data ?? null,
      stack: errorLogItem.stack ?? null,
    }) > MaximumErrorLogLength
  ) {
    logEntries.shift();
  }

  return logEntries.length;
}

function injectScript(tabId: number, func: () => void) {
  browser.scripting
    .executeScript({
      target: { tabId },
      files: ["js/vendor.js", "js/popup.js"],
    })
    .then(() => {
      browser.scripting.executeScript({
        target: {
          tabId,
        },
        func,
      });
    });
}

browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const settings: ExtensionLocalSettings = await getLocalSettings(
    browser.storage.local
  );
  const syncSettings: ExtensionSyncSettings = await getSyncSettings(
    browser.storage.sync
  );
  const url = tab.url;

  if (
    !settings ||
    !settings.url ||
    !settings.apiKey ||
    !syncSettings.searchMatch.backgroundEnabled ||
    !url ||
    changeInfo.status !== "loading"
  ) {
    return;
  }

  try {
    const mentions = await _getUrlMentions(settings.url, settings.apiKey, url);

    if (mentions.count > 0) {
      browser.action.setBadgeText({
        text: `${mentions.count}`,
        tabId,
      });
      browser.action.setTitle({
        title: `${mentions.count} mentions`,
        tabId,
      });
    } else {
      browser.action.setBadgeText({
        text: "",
        tabId,
      });
      browser.action.setTitle({
        title: "",
        tabId,
      });
    }

    if (mentions.direct.length > 0) {
      browser.action.setBadgeBackgroundColor({
        color: "#A68B36",
        tabId,
      });
    } else if (mentions.mentions.length > 0) {
      browser.action.setBadgeBackgroundColor({
        color: "#3D7D98",
        tabId,
      });
    }

    if (
      syncSettings.searchMatch.autoOpen === "direct-message" &&
      mentions.direct.length > 0 &&
      mentions.direct.filter((match) => match.meta.frontmatter["web-message"])
        .length > 0
    ) {
      injectScript(tabId, () => window.ObsidianWeb.showPopUpMessage());
    } else if (
      syncSettings.searchMatch.autoOpen === "direct" &&
      mentions.direct.length > 0
    ) {
      injectScript(tabId, () => window.ObsidianWeb.showPopUpMessage());
    } else if (
      syncSettings.searchMatch.autoOpen === "mention" &&
      mentions.count > 0 // Any direct or mention is sufficient
    ) {
      injectScript(tabId, () => window.ObsidianWeb.showPopUpMessage());
    } else if (syncSettings.searchMatch.hoverEnabled) {
      injectScript(tabId, () => {});
    }

    console.log("Processing pageview");
    for (const mention of mentions.direct) {
      console.log("Looking at direct mentions");
      if (typeof mention.meta.frontmatter["web-badge-color"] === "string") {
        browser.action.setBadgeBackgroundColor({
          color: mention.meta.frontmatter["web-badge-color"],
          tabId,
        });
      }
      if (typeof mention.meta.frontmatter["web-badge-message"] === "string") {
        browser.action.setBadgeText({
          text: mention.meta.frontmatter["web-badge-message"],
          tabId,
        });
        browser.action.setTitle({
          title: mention.meta.frontmatter["web-badge-message"],
          tabId,
        });
      }
    }
  } catch (e) {
    browser.action.setBadgeBackgroundColor({
      color: "#FF0000",
      tabId,
    });
    browser.action.setBadgeText({
      text: "ERR",
      tabId,
    });
    browser.action.setTitle({
      title: `ERR: ${e}`,
      tabId,
    });
    log(e as Error);
    console.error(e);
  }
});

browser.action.onClicked.addListener((tab) => {
  if (tab.id) {
    injectScript(tab.id, () => {
      window.ObsidianWeb.togglePopUp();
    });
  } else {
    console.error("No tab ID found when attempting to inject into tab", tab);
  }
});

browser.runtime.onMessage.addListener(
  (message: BackgroundRequest, sender, sendResponse) => {
    log({
      message: `Incoming ${message.type} background request`,
      data: {
        sender,
        message,
      },
    });
    (async () => {
      switch (message.type) {
        case "check-has-host-permission":
          const hasHostPermission = await browser.permissions.contains({
            origins: [message.url],
          });
          log({
            message: "check-has-host-permission result",
            data: hasHostPermission,
          });
          sendResponse(hasHostPermission);
          break;
        case "request-host-permission":
          const granted = await browser.permissions.request({
            origins: [message.url],
          });
          log({
            message: "request-host-permission result",
            data: granted,
          });
          sendResponse(granted);
          break;
        case "check-keyboard-shortcut":
          const commands = await browser.commands.getAll();
          for (const command of commands) {
            if (command.name === "_execute_action") {
              log({
                message: "check-keyboard-shortcut result",
                data: command.shortcut,
              });
              sendResponse(command.shortcut);
              return;
            }
          }
          sendResponse("");
          break;
        case "obsidian-request-verify":
          try {
            const response = await _obsidianRequest(
              message.request.url,
              message.request.apiKey,
              "/",
              message.request.options
            );
            const result: Partial<ObsidianResponse> = {
              status: response.status,
            };

            result.headers = {};
            for (const [name, value] of response.headers.entries()) {
              result.headers[name] = value;
            }

            const text = await response.text();
            let jsonData;
            result.ok = true;
            try {
              jsonData = JSON.parse(text);
              result.data = jsonData;
            } catch (e) {}
            log({
              message: "obsidian-request-verify response parsed",
              data: {
                request: {
                  url: message.request.url,
                  apiKey: message.request.apiKey,
                  options: message.request.options,
                },
                response: {
                  status: response.status,
                  json: jsonData,
                  text,
                },
              },
            });
            sendResponse(result as ObsidianResponse);
          } catch (e) {
            log({
              message: "obsidian-request-verify request failed",
              data: {
                request: {
                  url: message.request.url,
                  apiKey: message.request.apiKey,
                  options: message.request.options,
                },
                error: e,
              },
            });
            sendResponse({
              ok: false,
              error: (e as Error).toString(),
            } as ObsidianResponseError);
          }
          break;
        case "obsidian-request":
          try {
            const settings = await getLocalSettings(browser.storage.local);
            const response = await _obsidianRequest(
              settings.url,
              settings.apiKey,
              message.request.path,
              message.request.options
            );
            const result: Partial<ObsidianResponse> = {
              status: response.status,
            };

            result.headers = {};
            for (const [name, value] of response.headers.entries()) {
              result.headers[name] = value;
            }

            const text = await response.text();
            let jsonData;
            result.ok = true;
            try {
              jsonData = JSON.parse(text);
              result.data = jsonData;
            } catch (e) {}
            log({
              message: "obsidian-request response parsed",
              data: {
                request: {
                  path: message.request.path,
                  options: message.request.options,
                },
                response: {
                  status: response.status,
                  json: jsonData,
                  text,
                },
              },
            });
            sendResponse(result as ObsidianResponse);
          } catch (e) {
            log({
              message: "obsidian-request request failed",
              data: {
                request: {
                  path: message.request.path,
                  options: message.request.options,
                },
                error: e,
              },
            });
            sendResponse({
              ok: false,
              error: (e as Error).toString(),
            } as ObsidianResponseError);
          }
          break;
        case "background-error-log":
          sendResponse(logEntries);
          break;
      }
    })();
    return true;
  }
);
