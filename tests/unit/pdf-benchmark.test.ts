import { describe, it, expect } from 'vitest';
import { extractFromDocument } from '../../src/server/services/documentExtractor.js';
import { makePdf, FILLER } from '../fixtures/documents/buildFixtures.js';

describe('DOC-10: Local Document Reading & Two-Stage Extraction Benchmark', () => {
  it('evaluates 15 deterministic digital and scanned PDF fixtures and verifies two-stage routing and latency', async () => {
    const sample: Array<{ name: string; buffer: Buffer; expectDigital: boolean }> = [];
    for (let i = 0; i < 12; i++) {
      sample.push({
        name: `digital-notice-${i + 1}.pdf`,
        expectDigital: true,
        buffer: makePdf([
          `INVITATION FOR BIDS NO. BENCH-${2026}-${100 + i}`,
          'Procuring Agency: Federal Directorate of Education Islamabad',
          `Submission Deadline: ${15 + (i % 10)} December 2026 at 14:00 hrs`,
          'Estimated Cost: PKR 45,000,000',
          ...FILLER
        ])
      });
    }
    for (let i = 0; i < 3; i++) {
      sample.push({
        name: `scanned-notice-${i + 1}.pdf`,
        expectDigital: false,
        buffer: makePdf([])
      });
    }

    // Warm up pdfjs-dist worker/module loader once outside per-document latency timing
    await extractFromDocument(sample[0].buffer, 'application/pdf', 'warmup.pdf', {
      allowVisionCall: () => false,
      allowAiCrossCheck: false
    });

    let digitalCount = 0;
    let scannedCount = 0;
    let totalTimeMs = 0;

    for (const item of sample) {
      const start = performance.now();
      const res = await extractFromDocument(item.buffer, 'application/pdf', item.name, {
        allowVisionCall: () => false,
        allowAiCrossCheck: false
      });
      const elapsed = performance.now() - start;
      totalTimeMs += elapsed;

      if (res.textChars >= 200) {
        digitalCount++;
        expect(res.extractionMethod).toBe('local_text_regex');
      } else {
        scannedCount++;
        expect(res.extractionMethod).toBe('none');
      }
    }

    const avgTimeMs = totalTimeMs / sample.length;
    console.log(`\n--- DOC-10 Benchmark Summary ---`);
    console.log(`- Evaluated Fixture PDFs: ${sample.length}`);
    console.log(
      `- Digital Text Layer Extracted Locally: ${digitalCount}/${sample.length} (${Math.round((digitalCount / sample.length) * 100)}%)`
    );
    console.log(
      `- Scanned / Needs Vision Fallback: ${scannedCount}/${sample.length} (${Math.round((scannedCount / sample.length) * 100)}%)`
    );
    console.log(`- Average Extraction Latency: ${avgTimeMs.toFixed(1)} ms per document (Target < 500ms)`);

    // 1. Digital extraction rate >= 60%
    expect(digitalCount / sample.length).toBeGreaterThanOrEqual(0.6);
    // 2. Average local latency < 500 ms after warm-up (zero API cost)
    expect(avgTimeMs).toBeLessThan(500);
  });
});
