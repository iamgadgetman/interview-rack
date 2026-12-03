pdf.js 6.5.438 from the npm package pdfjs-dist (https://github.com/mozilla/pdf.js), Apache-2.0 (see LICENSE).
Only the two browser builds are vendored. The cloud build loads them when a visitor opens a PDF.
To update: npm pack pdfjs-dist, then copy package/build/pdf.min.mjs and pdf.worker.min.mjs here.
