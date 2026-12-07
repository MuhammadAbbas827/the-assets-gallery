'use strict';
/**
 * Safe cleanup of Vercel Blob images that are no longer used.
 *
 * A blob is deleted only when ALL of these hold:
 *  - the URL is a Vercel Blob URL (never a local /assets or /uploads path, never another host)
 *  - no product, product gallery image, category, collection or past order line still references it
 *  - the caller gave us a delete function (i.e. a Blob token is configured)
 * Every failure is logged and swallowed: cleanup must never break an admin save/delete.
 * Dependencies are injected so the logic can be unit-tested without a database or Blob account.
 */
const BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';

// Fixed whitelist (never built from user input): every place an image URL can be stored.
const REFERENCE_COLUMNS = [
  ['products', 'image_path'],
  ['product_images', 'image_path'],
  ['categories', 'image_path'],
  ['collections', 'image_path'],
  ['order_items', 'image_path']
];

function isBlobUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && url.hostname.endsWith(BLOB_HOST_SUFFIX);
  } catch {
    return false;
  }
}

async function isImageReferenced(query, imageUrl) {
  for (const [table, column] of REFERENCE_COLUMNS) {
    const result = await query(`SELECT 1 FROM ${table} WHERE ${column} = $1 LIMIT 1`, [imageUrl]);
    if (result.rowCount > 0) return true;
  }
  return false;
}

async function deleteBlobIfUnreferenced({ query, del, url, logger = console }) {
  try {
    if (typeof del !== 'function') return { deleted: false, reason: 'blob-not-configured' };
    if (!isBlobUrl(url)) return { deleted: false, reason: 'not-a-blob-url' };
    if (await isImageReferenced(query, url)) return { deleted: false, reason: 'still-referenced' };
    await del(url);
    return { deleted: true, reason: 'deleted' };
  } catch (error) {
    logger.error('Blob cleanup failed:', error.message);
    return { deleted: false, reason: 'error' };
  }
}

module.exports = { isBlobUrl, isImageReferenced, deleteBlobIfUnreferenced, REFERENCE_COLUMNS };
