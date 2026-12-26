import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseContentDispositionFilename,
  projectFileUrl,
  shouldUseNativeDocumentPicker,
} from '../src/components/projectFileReceipt.js';

test('a restored file points to its own local case and selected frozen revision',()=>{
  assert.equal(projectFileUrl('http://127.0.0.1:8901/cases/12?model_revision=35'),'http://127.0.0.1:8901/cases/12?model_revision=35');
  assert.equal(projectFileUrl('http://[::1]:8901/cases/12'),'http://[::1]:8901/cases/12');
});
test('untrusted and malformed restoration destinations cannot become open links',()=>{
  for(const value of ['javascript:alert(1)','https://remote.example/cases/1','http://user:pass@localhost/cases/1','http://localhost/cases/0','http://localhost/cases/1?redirect=somewhere','http://localhost/cases/1#token','http://localhost/cases/1?model_revision=NaN'])assert.throws(()=>projectFileUrl(value));
});

test('shouldUseNativeDocumentPicker routes regular browser sessions to BrowserProjectImport without hanging', () => {
  // Updated backend contract: available=false, browser_upload_available=true in browser sessions
  assert.equal(
    shouldUseNativeDocumentPicker(
      { available: false, browser_upload_available: true },
      { hasWebView: false, webdriver: false, pageOrigin: 'http://127.0.0.1:5173', apiOrigin: 'http://127.0.0.1:8000' }
    ),
    false
  );
  // Defense-in-depth: even if backend reported available=true, cross-origin or non-WebView browser uses file input
  assert.equal(
    shouldUseNativeDocumentPicker(
      { available: true, browser_upload_available: true },
      { hasWebView: false, webdriver: false, pageOrigin: 'http://127.0.0.1:18173', apiOrigin: 'http://127.0.0.1:18080' }
    ),
    false
  );
  assert.equal(
    shouldUseNativeDocumentPicker(
      { available: true, browser_upload_available: true },
      { hasWebView: false, webdriver: false, pageOrigin: 'http://127.0.0.1:8000', apiOrigin: 'http://127.0.0.1:8000' }
    ),
    false
  );
  // Automated WebDriver session never invokes blocking OS dialog
  assert.equal(
    shouldUseNativeDocumentPicker(
      { available: true, browser_upload_available: true },
      { hasWebView: true, webdriver: true, pageOrigin: 'http://127.0.0.1:8900', apiOrigin: 'http://127.0.0.1:8900' }
    ),
    false
  );
  // Native Windows WebView2 shell uses native OS document picker
  assert.equal(
    shouldUseNativeDocumentPicker(
      { available: true, browser_upload_available: true },
      { hasWebView: true, webdriver: false, pageOrigin: 'http://127.0.0.1:8900', apiOrigin: 'http://127.0.0.1:8900' }
    ),
    true
  );
});

test('parseContentDispositionFilename decodes UTF-8 filenames, strips paths, and falls back cleanly for cross-origin blob saves', () => {
  assert.equal(
    parseContentDispositionFilename("attachment; filename*=utf-8''1064nm%20%E8%B0%90%E6%8C%AF%E8%85%94.beamweft", 'beamweft-case-3.beamweft'),
    '1064nm 谐振腔.beamweft'
  );
  assert.equal(
    parseContentDispositionFilename('attachment; filename="beamweft-case-7-bundle.zip"', 'beamweft-case-7.zip'),
    'beamweft-case-7-bundle.zip'
  );
  assert.equal(
    parseContentDispositionFilename('attachment; filename="../../nested/demo.beamweft"', 'beamweft-case-1.beamweft'),
    'demo.beamweft'
  );
  assert.equal(
    parseContentDispositionFilename('', 'beamweft-case-9.beamweft'),
    'beamweft-case-9.beamweft'
  );
});
