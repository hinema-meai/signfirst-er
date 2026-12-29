#!/usr/bin/env python3
"""Playwright UI, accessibility and mock-flow test for SignFirst ER.

  python3 tests/test_ui.py

Serves the static app with python http.server, runs every check in Chromium,
writes screenshots to ./screenshots and ./preview-16x9.png, and writes
tests/ui-test-report.json. Exit code 0 only when every check passes.
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "screenshots"
SHOTS.mkdir(exist_ok=True)
REPORT = Path(__file__).resolve().parent / "ui-test-report.json"


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


PORT = free_port()
BASE = f"http://127.0.0.1:{PORT}"

results: list[dict] = []


def check(name: str, cond: bool, detail: str = ""):
    results.append({"name": name, "pass": bool(cond), "detail": str(detail)[:400]})
    print(("PASS " if cond else "FAIL ") + name + (f" - {detail}" if detail else ""))


def start_server():
    proc = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", str(ROOT)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    t0 = time.time()
    while time.time() - t0 < 15:
        try:
            with urllib.request.urlopen(BASE + "/index.html", timeout=1) as r:
                if r.status == 200:
                    return proc
        except Exception:
            time.sleep(0.2)
    proc.terminate()
    raise RuntimeError("static server did not start")


def contrast_ratio(page, selector: str) -> float:
    return page.evaluate(
        """(sel) => {
          const el = document.querySelector(sel);
          const cs = getComputedStyle(el);
          const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number);
          const lum = ([r, g, b]) => {
            const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const a = lum(rgb(cs.color));
          const csBody = getComputedStyle(document.body);
          const b = lum(rgb(csBody.backgroundColor));
          const hi = Math.max(a, b), lo = Math.min(a, b);
          return (hi + 0.05) / (lo + 0.05);
        }""",
        selector,
    )


def signs_wait(page):
    page.wait_for_function(
        "() => { const t = document.querySelector('#transcript'); return t && t.textContent.indexOf('Transcript: ') === 0; }",
        timeout=8000,
    )


def capture_answer(page, expect_text: str):
    page.click("#signBtn")
    page.wait_for_function("() => document.querySelector('#signBtn').textContent.includes('Stop signing')")
    page.wait_for_timeout(150)
    page.click("#signBtn")
    signs_wait(page)
    val = page.input_value("#answerInput")
    check(f"captured answer contains '{expect_text[:28]}'", expect_text in val, val[:80])


def main() -> int:
    proc = start_server()
    console_errors: list[str] = []
    try:
        with sync_playwright() as p:
            # ============================ DESKTOP 16:9 ============================
            browser = p.chromium.launch()
            ctx = browser.new_context(viewport={"width": 1600, "height": 900})
            page = ctx.new_page()
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: console_errors.append("pageerror: " + str(e)))
            page.goto(BASE + "/index.html", wait_until="networkidle")

            # --- Welcome & structure ---
            check("page title has SignFirst ER", "SignFirst ER" in page.title(), page.title())
            check("html lang is en", page.get_attribute("html", "lang") == "en")
            check("h1 welcome heading", page.inner_text("#welcomeTitle") == "Sign first. Not last.", page.inner_text("#welcomeTitle"))
            badge = page.inner_text("#modeBadge")
            check("mode badge is simulated demo", "DEMO MODE" in badge and "simulated" in badge, badge)
            live = page.get_attribute("#liveStatus", "aria-live")
            check("live region aria-live polite", live == "polite", str(live))
            check("live region role status", page.get_attribute("#liveStatus", "role") == "status")
            check("progressbar role and value", page.get_attribute("#progressbar", "role") == "progressbar" and page.get_attribute("#progressbar", "aria-valuenow") == "0")
            check("progress max 6", page.get_attribute("#progressbar", "aria-valuemax") == "6")

            # skip link is first focusable
            page.keyboard.press("Tab")
            first = page.evaluate("() => document.activeElement && document.activeElement.className")
            check("first Tab lands on skip link", "skip-link" in (first or ""), str(first))
            page.keyboard.press("Enter")
            page.wait_for_timeout(150)
            check("skip link moves focus to main", page.evaluate("() => document.activeElement && document.activeElement.id") == "main")
            page.evaluate("() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0,0); }")

            overflow0 = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check("desktop welcome no horizontal overflow", overflow0 <= 1, f"overflow={overflow0}px")

            box = page.locator("#useAsl").bounding_box()
            check("Use ASL target height >= 48px", box["height"] >= 48, f"{box['height']:.0f}px")
            fs_lead = page.eval_on_selector(".hero-lead", "el => parseFloat(getComputedStyle(el).fontSize)")
            check("hero lead text >= 18px", fs_lead >= 18, f"{fs_lead}px")
            page.screenshot(path=str(SHOTS / "01-welcome.png"))

            # --- Q1 sign flow ---
            page.click("#useAsl")
            page.wait_for_selector("#qTitle")
            check("Q1 title", page.inner_text("#qTitle") == "What is your name?", page.inner_text("#qTitle"))
            check("progress value 1", page.get_attribute("#progressbar", "aria-valuenow") == "1")
            check("progress label Question 1 of 5", page.inner_text("#progressLabel") == "Question 1 of 5", page.inner_text("#progressLabel"))
            check("confirm disabled before answer", page.is_disabled("#confirmBtn"))
            page.click("#signBtn")
            page.wait_for_function("() => document.querySelector('#signBtn').textContent.includes('Stop signing')")
            cam_cls = page.get_attribute("#camera", "class")
            check("camera shows recording state", "recording" in cam_cls, cam_cls)
            check("camera status watching", "Watching your signing" in page.inner_text("#camStatus"), page.inner_text("#camStatus"))
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOTS / "02-signing-in-progress.png"))
            page.click("#signBtn")
            signs_wait(page)
            check("Q1 input filled Jamie Rivera", page.input_value("#answerInput") == "Jamie Rivera", page.input_value("#answerInput"))
            check("Q1 raw fingerspelling shown", "J-A-M-I-E R-I-V-E-R-A" in page.inner_text("#rawLine"), page.inner_text("#rawLine"))
            check("Q1 confidence high badge", "high" in page.inner_text("#confidenceBadge"), page.inner_text("#confidenceBadge"))
            page.wait_for_function("() => document.querySelector('#liveStatus').textContent.includes('Answer captured')")
            check("live region announces captured answer", "Answer captured: Jamie Rivera" in page.inner_text("#liveStatus"), page.inner_text("#liveStatus"))
            check("confirm enabled after answer", page.is_enabled("#confirmBtn"))
            page.evaluate("() => window.scrollTo(0, 0)")
            page.screenshot(path=str(ROOT / "preview-16x9.png"))
            page.screenshot(path=str(SHOTS / "03-question1-captured.png"))

            page.click("#confirmBtn")
            page.wait_for_function("() => document.querySelector('#qTitle').textContent.includes('What brings you')")
            check("Q2 title shown", "What brings you to the ER today?" == page.inner_text("#qTitle"), page.inner_text("#qTitle"))
            check("progress value 2", page.get_attribute("#progressbar", "aria-valuenow") == "2")

            # --- Q2 sign + edit ---
            capture_answer(page, "chest pain since this morning")
            page.fill("#answerInput", "I have had chest pain since this morning.")
            check("answer field is editable", page.input_value("#answerInput") == "I have had chest pain since this morning.")
            page.click("#confirmBtn")
            page.wait_for_function("() => document.querySelector('#qTitle').textContent.includes('Where does it hurt')")

            # --- Q3 pain scale + body chips ---
            check("Q3 has 11 pain buttons", page.locator(".pain-btn").count() == 11, str(page.locator(".pain-btn").count()))
            capture_answer(page, "left side of my chest")
            chest = page.locator(".area-chip[data-area='Chest']")
            check("Chest chip auto-selected from transcript", chest.get_attribute("aria-pressed") == "true")
            check("confirm still disabled without pain score", page.is_disabled("#confirmBtn"))
            page.click(".pain-btn[data-pain='7']")
            check("pain 7 aria-pressed", page.get_attribute(".pain-btn[data-pain='7']", "aria-pressed") == "true")
            check("pain 7 target >= 56px", page.locator(".pain-btn[data-pain='7']").bounding_box()["height"] >= 56)
            check("confirm enabled after pain score", page.is_enabled("#confirmBtn"))
            page.evaluate("() => window.scrollTo(0, 0)")
            page.screenshot(path=str(SHOTS / "04-question3-pain.png"))
            page.click("#confirmBtn")
            page.wait_for_function("() => document.querySelector('#qTitle').textContent.includes('Do you have any allergies')")

            # --- Q4 allergies: teach-back gate and sign-again ---
            capture_answer(page, "No allergies.")
            check("teach-back visible after allergy answer", page.is_visible("#teachback"))
            check("teach-back repeats the answer", 'You said: "No allergies."' in page.inner_text("#tbText"), page.inner_text("#tbText"))
            check("confirm blocked until teach-back", page.is_disabled("#confirmBtn"))
            page.screenshot(path=str(SHOTS / "05-teachback.png"))
            page.click("#tbAgain")
            page.wait_for_timeout(200)
            check("sign again clears the answer", page.input_value("#answerInput") == "" and page.is_disabled("#confirmBtn"))
            capture_answer(page, "No allergies.")
            page.click("#tbYes")
            check("teach-back hidden after confirm", not page.is_visible("#teachback"))
            check("confirm enabled after teach-back", page.is_enabled("#confirmBtn"))
            page.click("#confirmBtn")
            page.wait_for_function("() => document.querySelector('#qTitle').textContent.includes('What medicines do you take')")

            # --- Q5 medicines: medium confidence flag ---
            capture_answer(page, "metoprolol")
            badge_cls = page.get_attribute("#confidenceBadge", "class")
            badge_txt = page.inner_text("#confidenceBadge")
            check("medicine answer has medium confidence warning", "warn" in badge_cls and "medium" in badge_txt, badge_txt)
            check("medicine teach-back visible", page.is_visible("#teachback"))
            page.click("#tbYes")
            page.click("#confirmBtn")
            page.wait_for_function("() => document.querySelector('#reviewTitle')")
            check("progress value 6 on review", page.get_attribute("#progressbar", "aria-valuenow") == "6")

            # --- Review ---
            review = page.inner_text("#screen")
            for needle in ["Jamie Rivera", "chest pain since this morning", "Chest", "7 of 10", "No allergies", "metoprolol"]:
                check(f"summary shows '{needle}'", needle in review)
            flag = page.inner_text("#flagCount")
            check("one confidence flag on Medicines", "1 confidence flag" in flag and "Medicines" in flag, flag)
            check("assessment block flagged", "flagged" in (page.get_attribute("#sbarGrid .sbar-item:nth-child(3)", "class") or ""))
            page.screenshot(path=str(SHOTS / "06-review.png"))
            page.click("#sendBtn")
            page.wait_for_selector("#sentTitle")
            check("sent heading", "Sent to the triage nurse queue" in page.inner_text("#sentTitle"))
            payload = json.loads(page.inner_text("#summaryJson"))
            check("payload flags length 1", len(payload["flags"]) == 1 and payload["flags"][0]["id"] == "medicines", str(payload["flags"]))
            check("payload name and pain", payload["answers"]["name"] == "Jamie Rivera" and payload["answers"]["pain"] == 7)
            check("payload engine mock", payload["engine"] == "mock")
            check("payload language ase", payload["language"] == "ase")
            page.screenshot(path=str(SHOTS / "07-sent.png"))

            # --- Two-way talk ---
            page.click("#tabTalk")
            check("talk tab selected", page.get_attribute("#tabTalk", "aria-selected") == "true" and page.is_visible("#panelTalk"))
            check("check-in panel hidden", not page.is_visible("#panelCheckin"))
            page.click(".phrase-chip >> nth=0")
            check("phrase chip shows on patient view", page.inner_text("#patientView") == "Where does it hurt?", page.inner_text("#patientView"))
            pm_fs = page.eval_on_selector("#patientView", "el => parseFloat(getComputedStyle(el).fontSize)")
            check("patient message >= 28px", pm_fs >= 28, f"{pm_fs}px")
            page.fill("#nurseInput", "We will check your blood pressure now.")
            page.click("#showToPatient")
            check("typed nurse message shown", "blood pressure" in page.inner_text("#patientView"))
            page.click("#avatarPlay")
            check("avatar play pressed", page.get_attribute("#avatarPlay", "aria-pressed") == "true" and "playing" in page.get_attribute("#avatarStage", "class"))
            page.click("#replyBtn")
            page.wait_for_function("() => document.querySelector('#replyBtn').textContent.includes('Stop signing')")
            page.wait_for_timeout(150)
            page.click("#replyBtn")
            page.wait_for_function("() => document.querySelector('#nurseTranscript').textContent.indexOf('It hurts more') === 0", timeout=8000)
            check("patient reply reaches nurse transcript", "It hurts more when I take a deep breath." == page.inner_text("#nurseTranscript"))
            page.wait_for_function("() => document.querySelector('#liveStatus').textContent.includes('Patient said')")
            check("live region announces patient reply", "Patient said" in page.inner_text("#liveStatus"))
            page.click("#tbTalkYes")
            check("talk teach-back confirm shown", page.is_visible("#talkConfirm"))
            page.screenshot(path=str(SHOTS / "08-two-way-talk.png"))

            # --- Touch targets on talk panel ---
            small = page.evaluate(
                """() => Array.from(document.querySelectorAll('#panelTalk button')).filter(b => b.offsetParent !== null)
                   .map(b => ({t: b.textContent.trim().slice(0, 24), h: b.getBoundingClientRect().height}))
                   .filter(x => x.h < 48)"""
            )
            check("all talk buttons >= 48px tall", len(small) == 0, str(small))

            # --- Display settings ---
            page.click("#tabCheckin")
            ratio_normal = contrast_ratio(page, "#screen")
            check("normal text contrast >= 7:1", ratio_normal >= 7.0, f"{ratio_normal:.2f}")
            page.click("#contrastToggle")
            check("high contrast aria-pressed", page.get_attribute("#contrastToggle", "aria-pressed") == "true" and page.evaluate("() => document.body.classList.contains('hc')"))
            ratio_hc = contrast_ratio(page, "#screen")
            check("high contrast ratio >= 15:1", ratio_hc >= 15.0, f"{ratio_hc:.2f}")
            page.wait_for_function("() => document.querySelector('#liveStatus').textContent.includes('High contrast on')")
            check("live region announces high contrast", "High contrast on" in page.inner_text("#liveStatus"))
            page.screenshot(path=str(SHOTS / "09-high-contrast.png"))

            base_font = page.evaluate("() => parseFloat(getComputedStyle(document.documentElement).fontSize)")
            h_before = page.eval_on_selector("#sentTitle", "el => parseFloat(getComputedStyle(el).fontSize)") if page.locator("#sentTitle").count() else 0
            for _ in range(5):
                page.click("#fontUp")
            big_font = page.evaluate("() => parseFloat(getComputedStyle(document.documentElement).fontSize)")
            check("text size reaches 200 percent", abs(big_font / base_font - 2.0) < 0.01, f"{base_font}px -> {big_font}px")
            if h_before:
                h_after = page.eval_on_selector("#sentTitle", "el => parseFloat(getComputedStyle(el).fontSize)")
                check("heading scales with text size", h_after > h_before * 1.8, f"{h_before:.1f} -> {h_after:.1f}")
            page.click("#fontDown")
            page.click("#fontDown")
            page.click("#contrastToggle")
            page.click("#resetBtn")
            page.wait_for_selector("#welcomeTitle")
            check("reset returns to welcome", page.inner_text("#welcomeTitle") == "Sign first. Not last.")
            check("reset restores font size", page.evaluate("() => parseFloat(getComputedStyle(document.documentElement).fontSize)") == base_font)
            check("reset turns high contrast off", page.get_attribute("#contrastToggle", "aria-pressed") == "false")
            check("reset clears progress", page.get_attribute("#progressbar", "aria-valuenow") == "0")

            # --- Keyboard focus outline walk ---
            page.evaluate("() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0,0); }")
            page.keyboard.press("Tab")
            outlined = 0
            element_stops = 0
            seen = []
            for _ in range(12):
                info = page.evaluate(
                    "() => { const el = document.activeElement; const cs = getComputedStyle(el); return {tag: el.tagName, id: el.id, cls: el.className, style: cs.outlineStyle, width: parseFloat(cs.outlineWidth)}; }"
                )
                seen.append(info["id"] or info["tag"])
                if info["tag"] != "BODY":
                    element_stops += 1
                    if info["style"] != "none" and info["width"] >= 3:
                        outlined += 1
                page.keyboard.press("Tab")
            check("keyboard focus shows 3px outline on every element stop", element_stops >= 8 and outlined == element_stops, f"outlined={outlined}/{element_stops} stops={seen}")

            # --- Typing mode alternative ---
            page.click("#useType")
            page.wait_for_selector("#qTitle")
            check("typing mode hides camera", page.locator("#camera").count() == 0 and page.is_visible("#answerInput"))
            page.fill("#answerInput", "Type test")
            check("typing mode enables confirm", page.is_enabled("#confirmBtn"))
            page.click("#useSignBtn")
            page.wait_for_selector("#signBtn")
            check("can switch back to signing", page.is_visible("#signBtn"))

            # --- Live mode without passcode fails gracefully ---
            page2 = ctx.new_page()
            page2.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page2.on("pageerror", lambda e: console_errors.append("pageerror: " + str(e)))
            page2.goto(BASE + "/index.html?mode=live", wait_until="networkidle")
            check("live mode badge", "LIVE" in page2.inner_text("#modeBadge"), page2.inner_text("#modeBadge"))
            page2.click("#useAsl")
            page2.click("#signBtn")
            page2.wait_for_selector("#engineError:not([hidden])", timeout=8000)
            err_txt = page2.inner_text("#engineError")
            check("live failure shows readable message", "passcode" in err_txt.lower(), err_txt[:120])
            check("live failure offers demo fallback", page2.is_visible("#fallbackBtn"))
            page2.click("#fallbackBtn")
            page2.wait_for_timeout(200)
            check("fallback returns to demo mode", "DEMO MODE" in page2.inner_text("#modeBadge"), page2.inner_text("#modeBadge"))
            check("fallback hides error", not page2.is_visible("#engineError"))
            page2.close()

            # --- Screen-reader landmarks / aria ---
            page.goto(BASE + "/index.html", wait_until="networkidle")
            check("tabs use role=tab", page.get_attribute("#tabCheckin", "role") == "tab" and page.get_attribute("#panelCheckin", "role") == "tabpanel")
            page.click("#useAsl")
            check("question section labelled", page.get_attribute("#screen section", "aria-labelledby") == "qTitle")
            check("answer input has label", page.evaluate("() => !!document.querySelector('label[for=\"answerInput\"]')"))
            check("transcript aria-live polite", page.get_attribute("#transcript", "aria-live") == "polite")
            page.click("#confirmBtn") if False else None
            page.click("#backBtn")
            page.wait_for_selector("#welcomeTitle")
            check("back returns to welcome", page.inner_text("#welcomeTitle") == "Sign first. Not last.")

            # --- Reduced motion ---
            ctx_rm = browser.new_context(viewport={"width": 1280, "height": 800}, reduced_motion="reduce")
            prm = ctx_rm.new_page()
            prm.goto(BASE + "/index.html", wait_until="networkidle")
            prm.click("#useAsl")
            prm.click("#signBtn")
            prm.wait_for_timeout(200)
            anim = prm.eval_on_selector(".scan-frame", "el => getComputedStyle(el).animationName")
            bar_anim = prm.eval_on_selector(".bars span", "el => getComputedStyle(el).animationName")
            check("reduced motion stops scan animation", anim == "none", str(anim))
            check("reduced motion stops meter bars", bar_anim == "none", str(bar_anim))
            ctx_rm.close()

            ctx.close()

            # ============================ MOBILE 390x844 ============================
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
            mp = mctx.new_page()
            mp.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            mp.on("pageerror", lambda e: console_errors.append("pageerror: " + str(e)))
            mp.goto(BASE + "/index.html", wait_until="networkidle")
            ov = mp.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check("mobile welcome no horizontal overflow", ov <= 1, f"overflow={ov}px")
            mb = mp.locator("#useAsl").bounding_box()
            check("mobile Use ASL target >= 48px", mb["height"] >= 48, f"{mb['height']:.0f}px")
            mp.screenshot(path=str(SHOTS / "10-mobile-welcome.png"), full_page=True)
            mp.click("#useAsl")
            mp.wait_for_selector("#qTitle")
            ov2 = mp.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check("mobile question no horizontal overflow", ov2 <= 1, f"overflow={ov2}px")
            sb = mp.locator("#signBtn").bounding_box()
            check("mobile sign button visible and >= 48px", sb is not None and sb["height"] >= 48 and sb["y"] < 844, str(sb))
            fits = mp.evaluate("() => { const c = document.querySelector('#camera').getBoundingClientRect(); const card = document.querySelector('.question-card').getBoundingClientRect(); return c.right <= card.right + 1 && c.left >= card.left - 1; }")
            check("mobile camera stays inside its card", fits)
            mp.click("#signBtn")
            mp.wait_for_timeout(150)
            mp.click("#signBtn")
            mp.wait_for_function("() => document.querySelector('#transcript').textContent.indexOf('Transcript: ') === 0", timeout=8000)
            mp.screenshot(path=str(SHOTS / "11-mobile-question.png"), full_page=True)
            mp.click("#confirmBtn")
            mp.click("#signBtn")
            mp.wait_for_timeout(120)
            mp.click("#signBtn")
            mp.wait_for_function("() => document.querySelector('#transcript').textContent.indexOf('Transcript: ') === 0", timeout=8000)
            mp.click("#confirmBtn")
            mp.click("#signBtn")
            mp.wait_for_timeout(120)
            mp.click("#signBtn")
            mp.wait_for_function("() => document.querySelector('#transcript').textContent.indexOf('Transcript: ') === 0", timeout=8000)
            mp.click(".pain-btn[data-pain='5']")
            mp.screenshot(path=str(SHOTS / "12-mobile-pain.png"), full_page=True)
            ov3 = mp.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check("mobile pain screen no horizontal overflow", ov3 <= 1, f"overflow={ov3}px")
            mctx.close()

            browser.close()

        check("no console or page errors", len(console_errors) == 0, "; ".join(console_errors[:3]))
    finally:
        proc.terminate()

    passed = sum(1 for r in results if r["pass"])
    failed = [r for r in results if not r["pass"]]
    summary = {"total": len(results), "passed": passed, "failed": len(failed), "results": results}
    REPORT.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nTOTAL {passed}/{len(results)} PASS, {len(failed)} FAIL")
    for f in failed:
        print("  FAILED:", f["name"], "-", f["detail"])
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
