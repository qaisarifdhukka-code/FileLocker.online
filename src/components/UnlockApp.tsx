
import { useState, type DragEvent } from 'react';
import { argon2id } from 'hash-wasm';
import { LockOpen, File as FileIcon, Loader2, CheckCircle2, AlertCircle, Eye, EyeOff, RotateCcw, ShieldAlert, XCircle, Lock, ArrowRight } from 'lucide-react';
import { BlobReader } from '../tools/file-locker/vault/SequentialReader';
import { FolderUntar } from '../tools/file-locker/vault/FolderUntar';

const MAGIC_EXPECTED = [0x56, 0x4C, 0x4B, 0x54]; // "VLKT"
const HEADER_BASE = 5;
const META_LEN_SIZE = 4;
const NONCE_SIZE = 8;
const CHUNK_PLAIN = 10 * 1024 * 1024;
const CHUNK_ENC = CHUNK_PLAIN + 12 + 16;


function trackGA4Event(name: string, params?: Record<string, any>) {
  if (typeof window !== 'undefined' && (window as any).gtag) {
    try {
      (window as any).gtag('event', name, params);
    } catch {
      // safe fallback
    }
  }
}
function hexToBytes(hex: string) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) b[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  return b;
}

export default function UnlockApp({ hideHeader = false }: { hideHeader?: boolean } = {}) {
  const [file, setFile] = useState<File | null>(null);
  const [meta, setMeta] = useState<any>(null);
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('IDLE'); // IDLE, DECRYPTING, DONE, ERROR
  const [isDeriving, setIsDeriving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [nonVaultExt, setNonVaultExt] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [progress, setProgress] = useState(0);

  const getLockToolSuggestion = (ext: string | null) => {
    switch (ext) {
      case 'pdf':
        return { href: '/password-protect-pdf/', label: 'Password Protect PDF' };
      case 'xlsx':
      case 'xls':
      case 'csv':
        return { href: '/password-protect-excel/', label: 'Password Protect Excel' };
      case 'docx':
      case 'doc':
      case 'rtf':
        return { href: '/password-protect-word/', label: 'Password Protect Word' };
      case 'zip':
        return { href: '/password-protect-zip/', label: 'Password Protect ZIP' };
      default:
        return { href: '/lock-file/', label: 'Password Protect This File' };
    }
  };

  const selectVault = async () => {
    try {
      if (!window.showOpenFilePicker) throw new Error('fallback');
      // @ts-ignore
      const [fh] = await window.showOpenFilePicker({
        types: [{ description: 'Vault Files', accept: { '*/*': ['.vault'] } }]
      });
      const selected = await fh.getFile();
      processVaultFile(selected);
    } catch (err: any) {
      if (err.message === 'fallback' || err.name === 'TypeError') {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.vault';
        input.onchange = async (e: any) => {
          const selected = e.target.files[0];
          if (selected) processVaultFile(selected);
        };
        input.click();
      } else if (err.name !== 'AbortError') setErrorMsg(err.message);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFile = e.dataTransfer?.files?.[0];
    if (droppedFile) {
      processVaultFile(droppedFile);
    }
  };

  const processVaultFile = async (selected: File) => {
    try {
      setNonVaultExt(null);
      const fixedBuf = await selected.slice(0, HEADER_BASE + META_LEN_SIZE).arrayBuffer();
      const fixedArr = new Uint8Array(fixedBuf);

      const isMagicValid =
        fixedArr.length >= HEADER_BASE + META_LEN_SIZE &&
        MAGIC_EXPECTED.every((byte, idx) => fixedArr[idx] === byte);

      if (!isMagicValid) {
        const parts = selected.name.split('.');
        const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : 'file';
        setNonVaultExt(ext);
        trackGA4Event('non_vault_file_selected', { file_ext: ext });
        throw new Error('This file is not a FileLocker .vault archive.');
      }

      const metaLen = new DataView(fixedBuf).getUint32(HEADER_BASE, true);
      const metaStart = HEADER_BASE + META_LEN_SIZE;
      const metaBuf = await selected.slice(metaStart, metaStart + metaLen).arrayBuffer();
      const parsedMeta = JSON.parse(new TextDecoder().decode(metaBuf));

      const dataStart = metaStart + metaLen + NONCE_SIZE;

      setFile(selected);
            trackGA4Event('file_selected', { is_folder: false, file_size: selected.size, format: 'vault' });
      trackGA4Event('decryption_file_selected', { file_size: selected.size });
      setMeta({ ...parsedMeta, dataStart });
      setErrorMsg('');
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  const decryptVault = async () => {
    if (!password) { setErrorMsg('Please enter a password.'); return; }
    if (isDeriving || !file) return;

    try {
      setIsDeriving(true);
      setErrorMsg('');
      setStatus('DECRYPTING');
      trackGA4Event('decryption_started');

      const reader = new BlobReader(file);

      const fixedBuf = await reader.readBytes(HEADER_BASE + META_LEN_SIZE);
      if (!fixedBuf || fixedBuf.length < HEADER_BASE + META_LEN_SIZE) throw new Error('Invalid vault header');

      for (let i = 0; i < 4; i++) {
        if (fixedBuf[i] !== MAGIC_EXPECTED[i]) throw new Error('Not a valid FileLocker file.');
      }
      const metaLen = new DataView(fixedBuf.buffer, fixedBuf.byteOffset, fixedBuf.byteLength).getUint32(HEADER_BASE, true);

      const metaBuf = await reader.readBytes(metaLen);
      if (!metaBuf) throw new Error('Invalid metadata');
      const parsedMeta = JSON.parse(new TextDecoder().decode(metaBuf));

      await reader.readBytes(NONCE_SIZE);

      const salt = hexToBytes(parsedMeta.salt);
      const keyArray = await argon2id({
        password: password,
        salt: salt,
        parallelism: 1,
        iterations: 3,
        memorySize: 65536,
        hashLength: 32,
        outputType: 'binary'
      });

      const key = await crypto.subtle.importKey('raw', new Uint8Array(keyArray), { name: 'AES-GCM' }, false, ['decrypt']);

      let downloadName = parsedMeta.originalName;
      if (parsedMeta.encryptedName) {
        let decName;
        try {
          const encNameBuf = hexToBytes(parsedMeta.encryptedName);
          const nameIv = encNameBuf.slice(0, 12);

          try {
            const nameTag = encNameBuf.slice(12, 28);
            const nameData = encNameBuf.slice(28);
            const combinedName = new Uint8Array(nameData.length + nameTag.length);
            combinedName.set(nameData, 0);
            combinedName.set(nameTag, nameData.length);
            decName = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nameIv }, key, combinedName);
          } catch (e) {
            const tag = encNameBuf.slice(encNameBuf.length - 16);
            const data = encNameBuf.slice(12, encNameBuf.length - 16);
            const combinedName = new Uint8Array(data.length + tag.length);
            combinedName.set(data, 0);
            combinedName.set(tag, data.length);
            decName = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nameIv }, key, combinedName);
          }

          downloadName = new TextDecoder().decode(decName);
        } catch (e) {
          throw new Error('Invalid password or corrupted vault file.');
        }
      }

      const firstChunkBuf = await reader.readBytes(CHUNK_ENC);
      let firstChunkDec;
      if (firstChunkBuf && firstChunkBuf.length >= 28) {
        const iv = firstChunkBuf.slice(0, 12);
        const tag = firstChunkBuf.slice(12, 28);
        const data = firstChunkBuf.slice(28);
        const combined = new Uint8Array(data.length + tag.length);
        combined.set(data, 0);
        combined.set(tag, data.length);

        try {
          const decBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);
          firstChunkDec = new Uint8Array(decBuffer);
        } catch (e) {
          throw new Error('Invalid password. Please try again.');
        }
      } else {
        throw new Error('Vault is empty or corrupted');
      }

      let writable;
      let untar: FolderUntar | null = null;
      let fallbackChunks: Uint8Array[] = [];
      let isFallback = false;

      try {
        if (parsedMeta.isFolder && downloadName.endsWith('.tar')) {
          if (!window.showDirectoryPicker) throw new Error('fallback_folder');
          window.alert("⚠️ IMPORTANT: BROWSER SECURITY ⚠️\n\nBrowsers block saving directly to your Desktop, Documents, or Downloads folder.\n\nWhen the next window opens, please CREATE A NEW EMPTY FOLDER and select it. FileLocker will place your unlocked folder neatly inside it.");
          // @ts-ignore
          const dirHandle = await window.showDirectoryPicker();
          untar = new FolderUntar(dirHandle);
        } else {
          if (!window.showSaveFilePicker) throw new Error('fallback_file');
          // @ts-ignore
          const saveFh = await window.showSaveFilePicker({ suggestedName: downloadName });
          // @ts-ignore
          writable = await saveFh.createWritable();
        }
      } catch (e: any) {
        if (e.message === 'fallback_file' || e.message === 'fallback_folder' || e.name === 'TypeError') {
          isFallback = true;
          
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js');
          }
          
          // --- QUOTA CHECK ---
          if (navigator.storage && navigator.storage.estimate) {
            const estimate = await navigator.storage.estimate();
            // Estimating required bytes. We use the original fileSize from meta or an approximation
            const requiredBytes = (parsedMeta.fileSize || file.size) + (100 * 1024 * 1024);
            if (estimate.quota !== undefined && estimate.usage !== undefined) {
              const available = estimate.quota - estimate.usage;
              if (available < requiredBytes) {
                throw new Error(`Your browser's privacy shields (e.g. Brave Shields) have blocked direct saving, and the secure sandbox doesn't have enough space for this file. Please turn off Shields for this site, or use Chrome/Edge.`);
              }
            }
          }
          // -------------------

          const opfsRoot = await navigator.storage.getDirectory();
          
          try { await opfsRoot.removeEntry(downloadName); } catch(err){}
          const opfsHandle = await opfsRoot.getFileHandle(downloadName, { create: true });
          const opfsWritable = await opfsHandle.createWritable();

          writable = {
            write: async (chunk: Uint8Array) => { await opfsWritable.write(chunk); },
            close: async () => {
              await opfsWritable.close();
              const a = document.createElement('a');
              a.href = `/__filelocker_download__/${encodeURIComponent(downloadName)}`;
              a.download = downloadName; // Download the raw file or .tar file
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            }
          };
        } else {
          reset();
          return;
        }
      }

      if (untar) {
        await untar.push(firstChunkDec, false);
      } else {
        await writable.write(firstChunkDec);
      }

      let bytesProcessed = firstChunkBuf.length;
      const totalDataSize = parsedMeta.fileSize || file.size - (HEADER_BASE + META_LEN_SIZE + metaLen + NONCE_SIZE);

      let chunkCounter = 1;
      while (true) {
        const chunkBuf = await reader.readBytes(CHUNK_ENC);
        if (!chunkBuf || chunkBuf.length === 0) break;
        if (chunkBuf.length < 28) break;

        const iv = chunkBuf.slice(0, 12);
        const tag = chunkBuf.slice(12, 28);
        const data = chunkBuf.slice(28);
        const combined = new Uint8Array(data.length + tag.length);
        combined.set(data, 0);
        combined.set(tag, data.length);

        const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);

        if (untar) {
          await untar.push(new Uint8Array(dec), false);
        } else {
          await writable.write(dec);
        }

        bytesProcessed += chunkBuf.length;
        if (totalDataSize > 0) {
          setProgress(Math.min(100, Math.round((bytesProcessed / totalDataSize) * 100)));
        }

        chunkCounter++;
        if (chunkCounter % 5 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }

      if (untar) {
        await untar.push(new Uint8Array(0), true);
      } else {
        await writable.close();
      }

      setPassword('');
      setIsDeriving(false);
      setStatus('DONE');
            trackGA4Event('decryption_success', { is_folder: meta?.isFolder });
      trackGA4Event('file_downloaded', { is_folder: meta?.isFolder });
      trackGA4Event('decryption_completed', { is_folder: meta?.isFolder });

    } catch (err: any) {
      console.error(err);
      setIsDeriving(false);
      setStatus('ERROR');
      const msg = err.message || '';
      setErrorMsg(
        err.name === 'OperationError' || msg.includes('auth') || msg.includes('operation') || msg.includes('Invalid password')
          ? 'Invalid password. Please try again.'
          : (msg || 'Decryption failed.')
      );
    }
  };

  const reset = () => {
    setPassword('');
    setStatus('IDLE');
    setProgress(0);
    setErrorMsg('');
    setNonVaultExt(null);
    setFile(null);
    setMeta(null);
  };

  const lockSuggestion = getLockToolSuggestion(nonVaultExt);

  return (
    <div className={`w-full h-full mx-auto ${hideHeader ? 'py-4' : 'py-12'} px-4 sm:px-6`}>

      {!hideHeader && (
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold text-gray-900 mb-3">Unlock a File</h1>
          <p className="text-gray-500">Restore a FileLocker protected <code className="text-brand-blue font-semibold">.vault</code> file using its password.</p>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">

        {/* STEP 1: SELECT FILE & ENTER PASSWORD */}
        {status === 'IDLE' && (
          <div className="p-6 sm:p-8 md:p-12 text-center">
            {!file ? (
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-3xl p-8 sm:p-12 max-w-2xl mx-auto flex flex-col items-center justify-center transition-all duration-300 group ${
                  isDragging
                    ? 'border-brand-blue bg-[#eef4ff] scale-[1.01]'
                    : 'border-[#d3e3fd] hover:bg-[#f4f8fc] bg-white'
                }`}
              >
                <div className="relative w-16 h-16 mb-5">
                  <div className="absolute inset-0 bg-brand-blue opacity-10 rounded-2xl group-hover:scale-110 group-hover:opacity-20 transition-all duration-300"></div>
                  <div className="absolute inset-0 flex items-center justify-center group-hover:-translate-y-1 transition-transform duration-300">
                    <LockOpen className="w-8 h-8 text-brand-blue" />
                  </div>
                </div>

                <p className="text-gray-700 font-semibold text-lg mb-2">
                  Drop your FileLocker <code className="text-brand-blue bg-blue-50 px-1.5 py-0.5 rounded text-base">.vault</code> file here, or{' '}
                  <button onClick={selectVault} className="text-brand-blue font-bold hover:underline focus:outline-none cursor-pointer">browse</button>
                </p>
                <p className="text-gray-400 text-sm font-medium">Decrypts <code className="text-gray-500 font-semibold">.vault</code> files created with FileLocker</p>

                {nonVaultExt ? (
                  <div className="mt-6 w-full text-left bg-amber-50/80 border border-amber-200 rounded-2xl p-5">
                    <div className="flex items-start gap-3">
                      <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <h3 className="text-sm font-bold text-amber-950 mb-1">
                          Not a FileLocker <code className="font-mono">.vault</code> archive
                        </h3>
                        <p className="text-xs text-amber-900/90 leading-relaxed mb-4">
                          This unlock tool decrypts <strong>.vault</strong> files encrypted with FileLocker (it cannot bypass or crack third-party PDF, ZIP, or Office passwords). Want to password-protect a file instead?
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <a
                            href={lockSuggestion.href}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-blue hover:bg-brand-blue-dark text-white text-xs font-bold transition-colors shadow-sm"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>{lockSuggestion.label}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </a>
                          <a
                            href="/lock-folder/"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 text-gray-800 border border-gray-200 text-xs font-semibold transition-colors"
                          >
                            <span>Lock a Folder</span>
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  errorMsg && (
                    <p className="mt-4 text-sm text-red-600 font-medium">{errorMsg}</p>
                  )
                )}
              </div>
            ) : (
              <div>
                <button onClick={reset} className="text-sm text-brand-blue hover:underline mb-6 flex items-center gap-1 font-medium">
                  <RotateCcw className="w-4 h-4" /> Change selection
                </button>

                <div className="bg-gray-50 rounded-lg p-4 border border-gray-200 flex items-center gap-4 mb-8">
                  <FileIcon className="w-8 h-8 text-gray-400" />
                  <div className="flex-1 min-w-0">
                    <h3 className="font-bold text-gray-900 truncate">{file.name}</h3>
                    {meta?.originalName && <p className="text-sm text-gray-500 truncate">Contains: {meta.originalName}</p>}
                  </div>
                </div>

                <div className="mb-8">
                  <label className="block text-sm font-bold text-gray-900 mb-2">Password</label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && decryptVault()}
                      placeholder="Enter the password"
                      className="w-full px-4 py-3 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-blue/20 focus:border-brand-blue transition-all text-gray-900"
                    />
                    <button onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-3 text-gray-400 hover:text-gray-700">
                      {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                    </button>
                  </div>
                  {meta?.hint && (
                    <p className="mt-2 text-sm text-brand-blue">Hint: {meta.hint}</p>
                  )}
                </div>

                {errorMsg && (
                  <div className="mb-6 p-4 bg-red-50 text-red-700 rounded-lg flex items-start gap-3 border border-red-100 text-left">
                    <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                    <div className="text-sm font-medium leading-relaxed w-full">
                      {errorMsg.includes('Please turn off Shields') ? (
                        <>
                          <strong className="block mb-1 text-red-800 text-base">File too large for your browser's secure sandbox</strong>
                          <p className="mb-3">{errorMsg.split('Please turn off Shields')[0]}</p>
                          <div className="bg-white rounded border border-red-200 shadow-sm text-red-900 flex flex-col divide-y divide-red-100">
                            <div className="p-3 flex flex-col gap-1">
                              <span className="text-red-800 text-[10px] font-bold tracking-wider uppercase">Option 1 (Recommended)</span>
                              <span>Use <strong className="font-extrabold underline decoration-red-400 underline-offset-2">Google Chrome</strong> or <strong className="font-extrabold underline decoration-red-400 underline-offset-2">Microsoft Edge</strong></span>
                            </div>
                            <div className="p-3 flex flex-col gap-1">
                              <span className="text-red-800 text-[10px] font-bold tracking-wider uppercase">Option 2</span>
                              <span>Turn off your browser's "Shields" for this site.</span>
                            </div>
                          </div>
                        </>
                      ) : (
                        errorMsg
                      )}
                    </div>
                  </div>
                )}

                <button onClick={decryptVault} disabled={!password || isDeriving} className="w-full bg-brand-blue hover:bg-brand-blue-dark text-white font-bold py-4 px-6 rounded-lg transition-colors flex items-center justify-center gap-2 text-lg disabled:opacity-50 disabled:cursor-not-allowed">
                  {isDeriving ? <><Loader2 className="w-5 h-5 animate-spin" /> Unlocking...</> : <><LockOpen className="w-5 h-5" /> Unlock & Save</>}
                </button>
                {meta?.isFolder ? (
                  <div className="mt-5 p-4 bg-blue-50 border border-blue-100 rounded-lg text-sm text-blue-800 text-left">
                    <strong className="flex items-center gap-2 mb-1"><AlertCircle className="w-4 h-4" /> Important: Browser Security</strong>
                    <p className="text-blue-700 leading-relaxed">
                      Browsers block saving directly to root folders, your Desktop, or Downloads. When prompted, <strong>create a new, empty folder</strong> and select it. FileLocker will place your unlocked folder neatly inside it.
                    </p>
                  </div>
                ) : (
                  <p className="text-center text-xs text-gray-400 mt-4">Your browser will ask you where to save the unlocked file.</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* STEP 2: PROCESSING */}
        {status === 'DECRYPTING' && (
          <div className="p-8 md:p-12 text-center">
            <div className="w-16 h-16 mx-auto mb-6 relative">
              <Loader2 className="w-16 h-16 text-brand-blue animate-spin" />
              <div className="absolute inset-0 flex items-center justify-center">
                <LockOpen className="w-6 h-6 text-brand-blue" />
              </div>
            </div>

            <h2 className="text-2xl font-bold text-gray-900 mb-2">Unlocking file</h2>
            <p className="text-gray-500 font-medium truncate max-w-sm mx-auto mb-8">{file?.name}</p>

            <div className="max-w-sm mx-auto mb-8">
              <div className="flex justify-between text-sm font-bold text-gray-700 mb-2">
                <span>Decrypting</span>
                <span className="text-brand-blue">{progress}%</span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                <div className="bg-brand-blue h-full rounded-full transition-all duration-300" style={{ width: `${progress}%` }}></div>
              </div>
            </div>

            <p className="text-sm text-gray-500 max-w-sm mx-auto">
              Please don't close this tab until the process is complete.
            </p>
          </div>
        )}

        {/* STEP 3: DONE */}
        {status === 'DONE' && (
          <div className="p-8 md:p-12 text-center">
            <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 className="w-10 h-10 text-green-600" />
            </div>

            <h2 className="text-2xl font-bold text-gray-900 mb-2">Unlock Complete</h2>
            <p className="text-gray-500 mb-8 max-w-sm mx-auto">Your file has been successfully decrypted and saved to your device.</p>

            <div className="flex flex-col sm:flex-row justify-center gap-4">
              <button onClick={reset} className="bg-white border border-gray-300 hover:bg-gray-50 text-gray-900 font-bold py-3 px-6 rounded-lg transition-colors">
                Unlock Another File
              </button>
            </div>
          </div>
        )}

        {/* ERROR */}
        {status === 'ERROR' && (
          <div className="p-8 md:p-12 text-center">
            <div className="w-20 h-20 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6">
              <XCircle className="w-10 h-10 text-red-600" />
            </div>

            <h2 className="text-2xl font-bold text-gray-900 mb-2">System Error</h2>
            <div className="text-gray-500 mb-8 max-w-sm mx-auto text-left">
              {errorMsg.includes('Please turn off Shields') ? (
                <div className="bg-red-50 text-red-700 p-4 rounded-lg border border-red-100 text-sm">
                  <strong className="block mb-2 text-red-800 text-base text-center">File too large for your browser</strong>
                  <p className="mb-4 text-center">{errorMsg.split('Please turn off Shields')[0]}</p>
                  <div className="bg-white rounded border border-red-200 shadow-sm text-red-900 flex flex-col divide-y divide-red-100">
                    <div className="p-3 flex flex-col gap-1 text-center">
                      <span className="text-red-800 text-[10px] font-bold tracking-wider uppercase">Option 1 (Recommended)</span>
                      <span>Use <strong className="font-extrabold underline decoration-red-400 underline-offset-2">Google Chrome</strong> or <strong className="font-extrabold underline decoration-red-400 underline-offset-2">Microsoft Edge</strong></span>
                    </div>
                    <div className="p-3 flex flex-col gap-1 text-center">
                      <span className="text-red-800 text-[10px] font-bold tracking-wider uppercase">Option 2</span>
                      <span>Turn off your browser's "Shields" for this site.</span>
                    </div>
                  </div>
                </div>
              ) : (
                <p>{errorMsg}</p>
              )}
            </div>

            <button onClick={() => { setStatus('IDLE'); setIsDeriving(false); }} className="bg-white border border-gray-300 hover:bg-gray-50 text-gray-900 font-bold py-3 px-6 rounded-lg transition-colors">
              Try Again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
