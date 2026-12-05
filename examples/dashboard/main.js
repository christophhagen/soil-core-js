import { connect } from "../../src/index.js";
import { defineWidgets } from "./widgets.js";

// Use a different server with e.g. `index.html?url=wss://example.com/soil`
const url = new URLSearchParams(location.search).get("url") ?? "ws://localhost:8080/soil";
const storage = connect(url);

const status = document.getElementById("status");
storage.onStatus((value) => { status.textContent = `${value[0].toUpperCase()}${value.slice(1)} · ${url}`; });

defineWidgets(storage);
