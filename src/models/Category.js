// Lists the admin can grow, like departments:
//   group 'ticket_type' – Task, Lead, Complaint… (tickets store the `key`)
//   group 'library'     – categories for quick links / images / PDFs (QR code, Catalogue…)
// Items store the `key`, so renaming a category never touches the items.
const mongoose = require('mongoose');

const GROUPS = ['ticket_type', 'library'];

// builtin: can be renamed but not deleted (the app relies on them).
const DEFAULTS = {
  ticket_type: [
    { key: 'task', name: 'Task', builtin: true },
    { key: 'lead', name: 'Lead', builtin: true }, // leads ask for won/lost when done
    { key: 'complaint', name: 'Complaint' },
    { key: 'order_followup', name: 'Order follow-up' },
    { key: 'other', name: 'Other', builtin: true },
  ],
  library: [
    { key: 'qr_code', name: 'QR code', builtin: true }, // shown on the "QR codes" page
    { key: 'catalogue', name: 'Catalogue' },
    { key: 'price_list', name: 'Price list' },
    { key: 'product_photo', name: 'Product photo' },
    { key: 'other', name: 'Other', builtin: true },
  ],
};

const categorySchema = new mongoose.Schema(
  {
    group: { type: String, enum: GROUPS, required: true },
    key: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    builtin: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
categorySchema.index({ group: 1, key: 1 }, { unique: true });

categorySchema.methods.toPublic = function toPublic() {
  return { id: this._id, key: this.key, name: this.name, builtin: this.builtin };
};

const Category = mongoose.model('Category', categorySchema);

// "Order Follow-up!" -> "order_follow_up"
const slug = (name) => String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'item';

// Adds any missing default categories (safe to call often).
async function ensureDefaults(group) {
  const have = await Category.find({ group });
  for (const d of DEFAULTS[group]) {
    if (have.some((c) => c.key === d.key)) continue;
    try {
      await Category.create({ group, ...d });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
}

async function list(group) {
  await ensureDefaults(group);
  const items = (await Category.find({ group })).sort((x, y) => x.name.localeCompare(y.name));
  // Keep "Other" last.
  return [...items.filter((c) => c.key !== 'other'), ...items.filter((c) => c.key === 'other')];
}

// Finds a category by key or by name (any case). With `createdBy`, creates it if new.
async function resolve(group, keyOrName, createdBy) {
  await ensureDefaults(group);
  const key = slug(keyOrName);
  const all = await Category.find({ group });
  const found = all.find((c) => c.key === keyOrName || c.key === key || c.name.toLowerCase() === String(keyOrName).trim().toLowerCase());
  if (found) return found;
  if (!createdBy) return null;
  return Category.create({ group, key, name: String(keyOrName).trim(), createdBy });
}

module.exports = { Category, GROUPS, DEFAULTS, slug, ensureDefaults, list, resolve };
