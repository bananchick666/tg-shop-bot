'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseResolved}=require('../scripts/native-ocr-deps');
test('native OCR dependency closure keeps optional libraries but leaves runtime glibc and loader alone',()=>{
 assert.deepEqual(parseResolved([
  'linux-vdso.so.1 (0x1234)',
  'libarchive.so.13 => /lib/x86_64-linux-gnu/libarchive.so.13 (0xabcd)',
  'libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0xabcd)',
  'libm.so.6 => /lib/x86_64-linux-gnu/libm.so.6 (0xabcd)',
  'libmvec.so.1 => /lib/x86_64-linux-gnu/libmvec.so.1 (0xabcd)',
  'libnss_dns.so.2 => /lib/x86_64-linux-gnu/libnss_dns.so.2 (0xabcd)',
  'libstdc++.so.6 => /lib/x86_64-linux-gnu/libstdc++.so.6 (0xabcd)',
  '/lib64/ld-linux-x86-64.so.2 (0x1234)'
 ].join('\n')),[
  {name:'libarchive.so.13',file:'/lib/x86_64-linux-gnu/libarchive.so.13'},
  {name:'libstdc++.so.6',file:'/lib/x86_64-linux-gnu/libstdc++.so.6'},
 ]);
 assert.throws(()=>parseResolved('libarchive.so.13 => not found'),/Unresolved/);
 assert.throws(()=>parseResolved('../evil.so => /tmp/path (0xabcd)'),/unsafe/);
 assert.throws(()=>parseResolved('libarchive.so.13 => relative/path (0xabcd)'),/unsafe/);
});
