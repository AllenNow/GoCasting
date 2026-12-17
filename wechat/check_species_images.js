#!/usr/bin/env node
/**
 * 鱼种图鉴图片占位校验
 *
 * 用法：
 *   node wechat/check_species_images.js           普通校验（缺图只提示）
 *   node wechat/check_species_images.js --strict  严格模式（缺图也算失败，发版前用）
 *
 * 校验规则：
 *   1. image 只能为空、https:// 或 cloud://，禁止 http://
 *   2. 有 image 时，imageCredit 必须写明许可（CC0 / CC BY / Public Domain / PD）
 *   3. 有 image 时，imageSource 必须是 http(s) 溯源链接
 *   4. 本地相对路径图片必须存在，且单张小于 120KB
 *   5. image 不得重复、id 不得重复
 *   6. 对照 docs/鱼种图片检索清单.csv：已填「选用文件页 URL」的行必须有作者与许可
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname);
const DATA_FILE = path.join(ROOT, 'miniprogram/pages/species/species.js');
const CSV_FILE = path.join(ROOT, 'docs/鱼种图片检索清单.csv');
const MINIPROGRAM = path.join(ROOT, 'miniprogram');
const STRICT = process.argv.indexOf('--strict') >= 0;
const MAX_LOCAL_BYTES = 120 * 1024;
const LICENSE_RE = /(CC0|CC[ -]?BY|Public Domain|PD|公有领域|公共领域)/i;

function fail(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }

const errors = [];
const warnings = [];

function readSpecies() {
  const src = fs.readFileSync(DATA_FILE, 'utf8');
  const blocks = src.split(/\n  \},\n/);
  const list = [];
  blocks.forEach(function(block) {
    const idm = /id:\s*(\d+)/.exec(block);
    if (!idm) return;
    const field = function(key) {
      const m = new RegExp(key + "\\s*:\\s*(['\"])([\\s\\S]*?)\\1").exec(block);
      return m ? m[2].trim() : '';
    };
    const latin = field('latin');
    if (!latin) return;
    list.push({
      id: parseInt(idm[1], 10),
      name: field('name'),
      latin: latin,
      category: field('category'),
      image: field('image'),
      credit: field('imageCredit'),
      source: field('imageSource'),
    });
  });
  return list;
}

function checkSpecies(list) {
  const ids = new Set();
  const images = new Map();
  let withImage = 0;

  list.forEach(function(s) {
    if (ids.has(s.id)) fail('[id] 重复：' + s.id);
    ids.add(s.id);

    if (!s.image) {
      warnings.push('[缺图] ' + s.id + ' ' + s.name + '（' + s.latin + '）');
      return;
    }
    withImage++;

    if (/^http:\/\//i.test(s.image)) {
      fail('[协议] ' + s.id + ' ' + s.name + ' 使用 http，小程序要求 https');
    } else if (!/^https:\/\//i.test(s.image) && !/^cloud:\/\//i.test(s.image) && !/^[./]/.test(s.image)) {
      fail('[地址] ' + s.id + ' ' + s.name + ' image 既不是 https/cloud 也不是本地路径：' + s.image);
    }

    if (!LICENSE_RE.test(s.credit)) {
      fail('[许可] ' + s.id + ' ' + s.name + ' imageCredit 未写明许可（CC0/CC BY/PD）：' + (s.credit || '空'));
    }
    if (!/^https?:\/\//i.test(s.source)) {
      fail('[溯源] ' + s.id + ' ' + s.name + ' imageSource 缺失或不是链接：' + (s.source || '空'));
    }

    if (/^[./]/.test(s.image)) {
      const abs = path.resolve(MINIPROGRAM, s.image.replace(/^\//, ''));
      if (!fs.existsSync(abs)) {
        fail('[文件] ' + s.id + ' ' + s.name + ' 本地图片不存在：' + s.image);
      } else if (fs.statSync(abs).size > MAX_LOCAL_BYTES) {
        fail('[体积] ' + s.id + ' ' + s.name + ' 本地图片超过 120KB：' + s.image);
      }
    }

    if (images.has(s.image)) {
      fail('[重复] 图片与 ' + images.get(s.image) + ' 相同：' + s.image);
    } else {
      images.set(s.image, s.id + ' ' + s.name);
    }
  });

  return { total: list.length, withImage: withImage };
}

// 简易 CSV 解析，支持双引号包裹与转义
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { inQuote = false; }
      else { cell += ch; }
    } else if (ch === '"') { inQuote = true; }
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') { cell += ch; }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function checkCsv() {
  if (!fs.existsSync(CSV_FILE)) {
    warn('[CSV] 未找到 ' + path.relative(ROOT, CSV_FILE));
    return;
  }
  const rows = parseCsv(fs.readFileSync(CSV_FILE, 'utf8').replace(/^\uFEFF/, ''));
  if (!rows.length) { warn('[CSV] 文件为空'); return; }
  const header = rows[0];
  const idx = function(name) { return header.indexOf(name); };
  const cPage = idx('选用文件页 URL');
  const cAuthor = idx('作者');
  const cLicense = idx('许可');
  if (cPage < 0 || cAuthor < 0 || cLicense < 0) {
    fail('[CSV] 表头缺少「选用文件页 URL / 作者 / 许可」列');
    return;
  }
  let filled = 0;
  rows.slice(1).forEach(function(r, i) {
    if (!r) return;
    const page = (r[cPage] || '').trim();
    if (!page) return;
    filled++;
    if (!(r[cAuthor] || '').trim()) fail('[CSV] 第 ' + (i + 2) + ' 行已选文件但缺「作者」');
    if (!(r[cLicense] || '').trim()) fail('[CSV] 第 ' + (i + 2) + ' 行已选文件但缺「许可」');
  });
  console.log('CSV 校验：' + (rows.length - 1) + ' 行，其中已选文件 ' + filled + ' 行');
}

function main() {
  const list = readSpecies();
  if (!list.length) {
    console.error('未从 species.js 解析到任何鱼种，请检查数据格式');
    process.exit(2);
  }
  const stat = checkSpecies(list);
  checkCsv();

  const missingList = warnings.filter(function(w) { return w.indexOf('[缺图]') === 0; });

  console.log('\n鱼种总数：' + stat.total + '　已配图：' + stat.withImage + '　待补图：' + (stat.total - stat.withImage));
  if (missingList.length) {
    console.log('\n待补图（前 10 条，完整见 CSV）：');
    missingList.slice(0, 10).forEach(function(w) { console.log('  ' + w.replace('[缺图] ', '')); });
    if (missingList.length > 10) console.log('  … 其余 ' + (missingList.length - 10) + ' 条');
  }

  if (errors.length) {
    console.log('\n错误 ' + errors.length + ' 项：');
    errors.forEach(function(e) { console.log('  ✗ ' + e); });
  }
  const otherWarnings = warnings.filter(function(w) { return w.indexOf('[缺图]') !== 0; });
  if (otherWarnings.length) {
    console.log('\n提示 ' + otherWarnings.length + ' 项：');
    otherWarnings.forEach(function(w) { console.log('  ! ' + w); });
  }

  if (errors.length || (STRICT && missingList.length)) {
    console.log('\n结果：未通过' + (STRICT && !errors.length ? '（严格模式要求全部配图）' : ''));
    process.exit(1);
  }
  console.log('\n结果：通过');
}

main();
