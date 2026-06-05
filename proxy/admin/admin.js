// Omniscope admin dashboard — vanilla JS, no build step.
// Polls /admin/api/status every 2s and renders the collectors table. All URLs
// are RELATIVE so the page works mounted under /admin/ (HTTP basic-auth creds
// are cached by the browser and replayed automatically on these same-origin
// requests).

(function () {
  "use strict";

  var REFRESH_MS = 2000;
  var INTERVAL_MIN = 1000;
  var INTERVAL_MAX = 3600000;

  var tbody = document.getElementById("collectors-body");
  var updatedAt = document.getElementById("updated-at");
  var connDot = document.getElementById("conn-dot");
  var elTables = document.getElementById("db-tables");
  var elSnapshots = document.getElementById("db-snapshots");
  var elSize = document.getElementById("db-size");

  var isEditing = false; // pause re-render while an interval input is open
  var toastEl = null;
  var toastTimer = null;

  function toast(msg, kind) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "toast";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.className = "show " + (kind || "");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = toastEl.className.replace("show", "").trim();
    }, 2600);
  }

  function setConn(ok) {
    connDot.className = "stat status-dot " + (ok ? "ok" : "bad");
    connDot.title = ok ? "connected" : "disconnected";
  }

  function setUpdated() {
    updatedAt.textContent = "updated " + new Date().toLocaleTimeString();
  }

  function fmtNum(n) {
    if (n == null) return "—";
    return Number(n).toLocaleString();
  }

  function fmtInterval(ms) {
    if (ms == null) return "—";
    return Number(ms).toLocaleString() + " ms";
  }

  function fmtRel(iso) {
    if (!iso) return "never";
    var then = Date.parse(iso);
    if (isNaN(then)) return "—";
    var s = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (s < 1) return "just now";
    if (s < 60) return s + "s ago";
    var m = Math.floor(s / 60);
    if (m < 60) return m + "m " + (s % 60) + "s ago";
    var h = Math.floor(m / 60);
    if (h < 24) return h + "h " + (m % 60) + "m ago";
    return Math.floor(h / 24) + "d ago";
  }

  function statusOf(c) {
    if (!c.enabled) return { icon: "⏸", label: "paused", cls: "paused" };
    var errAt = c.lastErrorAt ? Date.parse(c.lastErrorAt) : 0;
    var okAt = c.lastSuccessAt ? Date.parse(c.lastSuccessAt) : 0;
    if (c.lastError && errAt >= okAt) return { icon: "✗", label: "error", cls: "error" };
    return { icon: "✓", label: "running", cls: "running" };
  }

  function cell(text, cls) {
    var td = document.createElement("td");
    if (cls) td.className = cls;
    td.textContent = text;
    return td;
  }

  // --- API calls (relative URLs) ---
  function apiAction(name, action) {
    return fetch("api/collectors/" + encodeURIComponent(name) + "/" + action, {
      method: "POST",
      headers: { Accept: "application/json" },
    }).then(parseJsonResult);
  }

  function apiSetInterval(name, intervalMs) {
    return fetch("api/collectors/" + encodeURIComponent(name) + "/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ intervalMs: intervalMs }),
    }).then(parseJsonResult);
  }

  function parseJsonResult(res) {
    return res.json().then(function (body) {
      if (!res.ok) {
        var msg = (body && body.error) || ("HTTP " + res.status);
        var err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return body;
    });
  }

  function buildIntervalCell(c) {
    var td = document.createElement("td");
    td.className = "interval-cell num";
    var span = document.createElement("span");
    span.className = "interval-val";
    span.textContent = fmtInterval(c.intervalMs);
    td.appendChild(span);

    td.addEventListener("click", function () {
      if (td.querySelector("input")) return; // already editing
      isEditing = true;
      var input = document.createElement("input");
      input.type = "number";
      input.className = "interval-input";
      input.value = c.intervalMs;
      input.min = INTERVAL_MIN;
      input.max = INTERVAL_MAX;
      input.step = 1000;
      td.replaceChild(input, span);
      input.focus();
      input.select();

      var done = false;
      function finish(commit) {
        if (done) return;
        done = true;
        isEditing = false;
        var val = parseInt(input.value, 10);
        if (commit && val !== c.intervalMs && isFinite(val)) {
          if (val < INTERVAL_MIN || val > INTERVAL_MAX) {
            toast("Interval must be " + INTERVAL_MIN + "–" + INTERVAL_MAX + " ms", "err");
            refresh();
            return;
          }
          apiSetInterval(c.name, val)
            .then(function () {
              toast(c.name + " interval → " + val + " ms", "ok");
              refresh();
            })
            .catch(function (e) {
              toast("Failed: " + e.message, "err");
              refresh();
            });
        } else {
          // revert
          if (td.contains(input)) td.replaceChild(span, input);
        }
      }

      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      });
      input.addEventListener("blur", function () { finish(true); });
    });

    return td;
  }

  function buildActionsCell(c) {
    var td = document.createElement("td");
    var btn = document.createElement("button");
    if (c.enabled) {
      btn.className = "btn pause";
      btn.textContent = "Pause";
      btn.addEventListener("click", function () {
        btn.disabled = true;
        apiAction(c.name, "pause")
          .then(function () { toast(c.name + " paused", "ok"); refresh(); })
          .catch(function (e) { toast("Failed: " + e.message, "err"); btn.disabled = false; });
      });
    } else {
      btn.className = "btn resume";
      btn.textContent = "Resume";
      btn.addEventListener("click", function () {
        btn.disabled = true;
        apiAction(c.name, "resume")
          .then(function () { toast(c.name + " resumed", "ok"); refresh(); })
          .catch(function (e) { toast("Failed: " + e.message, "err"); btn.disabled = false; });
      });
    }
    td.appendChild(btn);
    return td;
  }

  function renderCollectors(collectors) {
    tbody.innerHTML = "";
    if (!collectors.length) {
      var tr = document.createElement("tr");
      tr.className = "empty";
      var td = document.createElement("td");
      td.colSpan = 9;
      td.textContent = "No collectors registered.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    collectors.forEach(function (c) {
      var tr = document.createElement("tr");
      tr.appendChild(cell(c.name, "col-name"));

      var st = statusOf(c);
      var stTd = document.createElement("td");
      stTd.className = "status " + st.cls;
      stTd.innerHTML = '<span class="icon"></span><span class="lbl"></span>';
      stTd.querySelector(".icon").textContent = st.icon;
      stTd.querySelector(".lbl").textContent = st.label;
      tr.appendChild(stTd);

      tr.appendChild(buildIntervalCell(c));
      tr.appendChild(cell(fmtRel(c.lastRunAt), "num"));
      tr.appendChild(cell(fmtNum(c.throughputPerMin) + "/min", "num"));
      tr.appendChild(cell(fmtNum(c.totalRuns), "num"));
      tr.appendChild(cell(fmtNum(c.totalFailures), "num"));

      var errTd = document.createElement("td");
      if (c.lastError) {
        errTd.innerHTML = '<span class="err"></span>';
        var span = errTd.querySelector(".err");
        span.textContent = c.lastError;
        span.title = c.lastError + (c.lastErrorAt ? " (" + fmtRel(c.lastErrorAt) + ")" : "");
      } else {
        errTd.innerHTML = '<span class="err none">—</span>';
      }
      tr.appendChild(errTd);

      tr.appendChild(buildActionsCell(c));
      tbody.appendChild(tr);
    });
  }

  function updateDbStats(db) {
    if (!db || db.error) {
      elTables.textContent = elSnapshots.textContent = elSize.textContent = "—";
      return;
    }
    elTables.textContent = fmtNum(db.totalTables);
    elSnapshots.textContent = fmtNum(db.flightSnapshotsRows);
    elSize.textContent = (db.dbSizeMb != null ? db.dbSizeMb : "—") + " MB";
  }

  function refresh() {
    return fetch("api/status", { headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) { setConn(false); return null; }
        return res.json();
      })
      .then(function (data) {
        if (!data) return;
        setConn(true);
        updateDbStats(data.db);
        if (!isEditing) renderCollectors(data.collectors || []);
        setUpdated();
      })
      .catch(function () { setConn(false); });
  }

  refresh();
  setInterval(refresh, REFRESH_MS);
})();
