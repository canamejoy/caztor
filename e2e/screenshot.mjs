// Takes the README screenshots: the app at 1440x900 with a short sample paper open in the editor and compiled, in the
// light and the dark theme. Needs the web app built, tectonic installed and its package bundle cached. Run it with a
// throwaway HOME and XDG_CONFIG_HOME so the project rail shows only the sample project (XDG_CACHE_HOME keeps Tectonic's
// cache):
//
//   XDG_CACHE_HOME="$HOME/.cache" HOME=$(mktemp -d) XDG_CONFIG_HOME=$(mktemp -d) \
//   CAZTOR_PLAYWRIGHT=/path/to/playwright/index.mjs node e2e/screenshot.mjs
//
// The images go to $CAZTOR_E2E_OUT (default: docs/images).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright, openApp, startServer } from "./lib.mjs";

const outDir = process.env.CAZTOR_E2E_OUT ?? resolve(dirname(fileURLToPath(import.meta.url)), "..", "docs", "images");
mkdirSync(outDir, { recursive: true });

const mainTex = String.raw`\documentclass[11pt]{article}
\usepackage{amsmath}
\usepackage[margin=1in]{geometry}

\title{Damped Oscillations in a Simple Pendulum}
\author{A. Researcher}
\date{December 2026}

\begin{document}
\maketitle

\begin{abstract}
We measure the decay of a simple pendulum's amplitude over two hundred swings and
fit it with a linearly damped model. The fitted damping ratio agrees with the value
predicted from air drag to within five percent.
\end{abstract}

\input{sections/introduction}
\input{sections/model}

\section{Results}
The amplitude decays exponentially, as Equation~\eqref{eq:solution} predicts.
Table~\ref{tab:fit} lists the fitted parameters.

\begin{table}[h]
  \centering
  \begin{tabular}{lcc}
    \hline
    Parameter & Fitted & Predicted \\
    \hline
    $\omega_0$ (rad/s) & $3.13 \pm 0.01$ & $3.13$ \\
    $\zeta$            & $0.012 \pm 0.001$ & $0.0115$ \\
    \hline
  \end{tabular}
  \caption{Fitted and predicted parameters.}
  \label{tab:fit}
\end{table}

\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;

const introduction = String.raw`\section{Introduction}
The simple pendulum is the classic example of harmonic motion~\cite{goldstein}.
Real pendulums lose energy to air drag and friction at the pivot, so their
amplitude decays over time. This note compares a measured decay with the
linearly damped model.
`;

const model = String.raw`\section{Model}
For small angles, the angle $\theta(t)$ obeys
\begin{equation}
  \ddot{\theta} + 2\zeta\omega_0\dot{\theta} + \omega_0^2\theta = 0,
  \label{eq:motion}
\end{equation}
where $\omega_0 = \sqrt{g/L}$ is the natural frequency and $\zeta$ the damping ratio.
For $\zeta < 1$ the solution is
\begin{equation}
  \theta(t) = \theta_0\, e^{-\zeta\omega_0 t} \cos\!\left(\omega_0\sqrt{1-\zeta^2}\, t\right).
  \label{eq:solution}
\end{equation}
`;

const refs = "@book{goldstein, author={Herbert Goldstein}, title={Classical Mechanics}, publisher={Addison-Wesley}, year={1980}}\n";

// A readable folder name, since the header and the project rail show it.
const dir = join(mkdtempSync(join(tmpdir(), "caztor-shot-")), "pendulum-paper");
mkdirSync(join(dir, "sections"), { recursive: true });
writeFileSync(join(dir, "main.tex"), mainTex);
writeFileSync(join(dir, "refs.bib"), refs);
writeFileSync(join(dir, "sections", "introduction.tex"), introduction);
writeFileSync(join(dir, "sections", "model.tex"), model);

const { chromium } = await loadPlaywright();
const server = await startServer(dir);
const browser = await chromium.launch();
try {
  for (const [scheme, file] of [["light", "caztor.png"], ["dark", "caztor-dark.png"]]) {
    const { page, problems } = await openApp(browser, server.url, { width: 1440, height: 900 }, scheme);
    const preview = page.getByRole("region", { name: "PDF preview" });
    // Fold the project rail (it holds only the sample project) so the editor and the PDF get the room.
    await page.getByRole("button", { name: "Hide projects" }).click();
    await page.getByRole("region", { name: "Files" }).getByRole("button", { name: /^main\.tex/ }).click();
    await page.getByRole("region", { name: "LaTeX editor" }).getByRole("textbox", { name: "main.tex" }).waitFor({ timeout: 5000 });
    await preview.getByRole("button", { name: "Compile", exact: true }).click();
    await page.locator(".pdf-viewer__page").first().waitFor({ timeout: 180000 });
    await preview.getByRole("button", { name: "Compile", exact: true }).waitFor({ timeout: 180000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(outDir, file) });
    console.log(`${file} written${problems.length > 0 ? ` (console: ${problems.join("; ")})` : ""}`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.stop();
}
