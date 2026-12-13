// The admin's shared library: quick links, often-used images (payment QR code,
// equipment photos) and PDFs (catalogues, price lists). Employees can copy/share them.
const mongoose = require('mongoose');

const resourceSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['link', 'image', 'pdf'], required: true },
    title: { type: String, required: true, trim: true },
    url: { type: String, required: true, trim: true },
    note: { type: String, trim: true }, // e.g. "Use for UPI payments"
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

resourceSchema.index({ kind: 1, title: 1 });

resourceSchema.methods.toPublic = function toPublic() {
  return { id: this._id, kind: this.kind, title: this.title, url: this.url, note: this.note, createdAt: this.createdAt };
};

module.exports = mongoose.model('Resource', resourceSchema);
