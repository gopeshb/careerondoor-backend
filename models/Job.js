const mongoose = require("mongoose");

const JobSchema = new mongoose.Schema(
  {
    sourceKey: String,
    sourceUrl: String,
    firstSeenAt: Date,
    expiresAt: Date,
    applicationDeadline: { type: Date, default: undefined },
    lastVerifiedAt: Date,
    preferredSkills: [String],
    role: { type: String, required: true, trim: true },
    min_experience: { type: Number, min: 0, default: 0 },
    max_experience: { 
      type: Number, 
      min: 0, 
      validate: {
        validator: function (value) {
          return value === undefined || value >= this.min_experience;
        },
        message: "max_experience must be greater than or equal to min_experience",
      },
    },
    country: { type: String, required: true, trim: true },
    cities: { type: [{ type: String, trim: true }], default: [] },
    remote: { type: Boolean, default: false },
    skills_required: { type: [String], default: [] },
    companyId: { 
      type: mongoose.Types.ObjectId, 
      ref: "Company", 
      required: true, 
      index: true 
    },
    userId: { 
      type: mongoose.Types.ObjectId, 
      ref: "User", 
      required() { return !(this.sourceKey || this.getFilter?.().sourceKey); },
      index: true 
    },
    min_salary: { type: Number, min: 0 },
    max_salary: { type: Number, min: 0 },
    currency: { type: String, trim: true, default: "INR" },
    applylink: { type: String, required: true, trim: true },
    last_date: { type: Date, required() { return !(this.sourceKey || this.getFilter?.().sourceKey); } },
    description: { type: String, required: true, trim: true, maxlength: 250 },
    verified: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// TTL index for automatic job deletion after the last date
JobSchema.index({ last_date: 1 }, { expireAfterSeconds: 0 });
JobSchema.index({ verified: 1, last_date: 1 });
JobSchema.index({ sourceKey: 1 }, { unique: true, sparse: true });
JobSchema.index({ verified: 1, expiresAt: 1 });

const Job = mongoose.model("Job", JobSchema);
module.exports = Job;
