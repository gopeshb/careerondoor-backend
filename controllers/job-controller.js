const isHttpsUrl = require("../config/https-url");
const getListingPage = require("../config/listing-page");
const activeJobs = require("../config/active-listings");
const Job = require("../models/Job")
const User = require("../models/User")
const mongoose = require("mongoose")
const { ObjectId } = mongoose.Types
const searchText = (value) => typeof value === 'string' ? value.trim().slice(0, 120) : '';
const literalRegex = (value) => Array.from(value, char => '.*+?^$()[]{}|\\'.includes(char) ? '\\' + char : char).join('');
exports.getJobs = async (req, res) => {
  try {
    const page = Number(req.query.page ?? 1);
    const requestedLimit = Number(req.query.limit ?? 10);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000 ||
        !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      return res.status(400).json({ message: 'Page and limit must be positive integers.' });
    }
    const limit = Math.min(100, requestedLimit);
    const skip = (page - 1) * limit;

    const query = activeJobs();

    const keyword = literalRegex(searchText(req.query.keyword));
    if (keyword) {
      query.$or = [
        { role: { $regex: keyword, $options: 'i' } },
        { skills_required: { $elemMatch: { $regex: keyword, $options: 'i' } } },
        { description: { $regex: keyword, $options: 'i' } },
      ];
    }

    if (req.query.experience) {
      if (req.query.experience === 'fresher') {
        query.min_experience = 0;
      } else if (req.query.experience === '0-2') {
        query.min_experience = { $gte: 0, $lte: 2 };
      } else if (req.query.experience === '2-5') {
        query.min_experience = { $gte: 2, $lte: 5 };
      } else if (req.query.experience === '5+') {
        query.min_experience = { $gte: 5 };
      }
    }

    const country = searchText(req.query.country);
    if (country && country !== 'all') {
      query.country = { $regex: '^' + literalRegex(country) + '$', $options: 'i' };
    }

    const city = searchText(req.query.city);
    if (city && city !== 'all') {
      query.cities = { $regex: '^' + literalRegex(city) + '$', $options: 'i' };
    }

    if (req.query.remote === 'true' || req.query.remote === 'false') {
      query.remote = req.query.remote === 'true';
    }

    const { $or: keywordFilters, ...listingFilters } = query;
    const pageStages = [
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $project: {
          _id: 1,
          role: 1,
          min_experience: 1,
          max_experience: 1,
          country: 1,
          cities: 1,
          remote: 1,
          skills_required: 1,
          min_salary: 1,
          max_salary: 1,
          currency: 1,
          applylink: 1,
          last_date: 1,
          applicationDeadline: 1,
          expiresAt: 1,
          sourceUrl: 1,
          description: 1,
          verified: 1,
          createdAt: 1,
          updatedAt: 1,
          company: {
            _id: '$companyDetails._id',
            name: '$companyDetails.name',
            workEnv: '$companyDetails.workEnv',
            jobSec: '$companyDetails.jobSec',
            salary: '$companyDetails.salary',
            avgRating: '$companyDetails.avgRating',
            TotalReviews: '$companyDetails.TotalReviews',
          },
        },
      }
    ];

    const { items: jobs, total: totalJobs } = await getListingPage(Job, {
      listingFilters, keywordFilters, keyword, pageStages,
    });

    const response = {
      jobs,
      totalJobs,
      currentPage: page,
      totalPages: Math.ceil(totalJobs / limit),
      cachedAt: new Date().toISOString(),
    };

    res.json(response);
  } catch (err) {
    console.error('Error fetching jobs:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

// Controller to get all available locations for dropdown
exports.getLocations = async (req, res) => {
  try {
    const locations = await Job.aggregate([
      { $match: activeJobs() },
      { $unwind: { path: '$cities', preserveNullAndEmptyArrays: true } },
      { $group: { _id: '$country', cities: { $addToSet: '$cities' } } },
      { $sort: { _id: 1 } },
    ]);
    const citiesByCountry = Object.fromEntries(locations.map(({ _id, cities }) =>
      [_id, [...new Set(cities.filter(Boolean).map(city => city.trim()).filter(Boolean))].sort()]
    ));
    const countries = Object.keys(citiesByCountry);
    const cities = [...new Set(Object.values(citiesByCountry).flat())].sort();
    res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    res.json({ countries, cities, citiesByCountry });
  } catch (err) {
    console.error("Error fetching locations:", err);
    res.status(500).json({ message: "Server error" });
  }
};
// Create a new job

exports.getJobById = async (req, res) => {
  try {
    const jobId = req.params.id

    // Validate ObjectId
    if (!mongoose.Types.ObjectId.isValid(jobId)) {
      return res.status(400).json({ message: "Invalid job ID format" })
    }

    // Use aggregation to get job with company details
    const job = await Job.aggregate([
      { $match: { _id: new ObjectId(jobId), ...activeJobs() } },
      {
        $lookup: {
          from: "companies",
          localField: "companyId",
          foreignField: "_id",
          as: "companyDetails",
        },
      },
      { $unwind: "$companyDetails" },
      {
        $project: {
          _id: 1,
          role: 1,
          min_experience: 1,
          max_experience: 1,
          country: 1,
          cities: 1,
          remote: 1,
          skills_required: 1,
          preferredSkills: 1,
          min_salary: 1,
          max_salary: 1,
          currency: 1,
          applylink: 1,
          last_date: 1,
          applicationDeadline: 1,
          expiresAt: 1,
          sourceUrl: 1,
          description: 1,
          verified: 1,
          createdAt: 1,
          updatedAt: 1,
          company: {
            _id: "$companyDetails._id",
            name: "$companyDetails.name",
            workEnv: "$companyDetails.workEnv",
            jobSec: "$companyDetails.jobSec",
            salary: "$companyDetails.salary",
            avgRating: "$companyDetails.avgRating",
            TotalReviews: "$companyDetails.TotalReviews",
          },
        },
      },
    ])

    if (!job || job.length === 0) {
      return res.status(404).json({ message: "Job not found" })
    }

    // Increment view count or track analytics here if needed

    res.json(job[0])
  } catch (err) {
    console.error("Error fetching job details:", err)
    res.status(500).json({ message: "Server error" })
  }
}

// Get all available locations for dropdown
// Create a new job
exports.createJob = async (req, res) => {
  try {
    const {
      role,
      min_experience,
      max_experience,
      country,
      cities,
      remote,
      skills_required,
      companyId,
      min_salary,
      max_salary,
      currency,
      applylink,
      last_date,
      description,
    } = req.body;

    // Validate required fields based on schema
    const requiredFields = {
      role: "Job role is required",
      country: "Country is required",
      companyId: "Company ID is required",
      applylink: "Application link is required",
      last_date: "Application deadline is required",
      description: "Job description is required",
    };

    const missingFields = Object.keys(requiredFields).filter(
      (field) => req.body[field] === undefined || req.body[field] === null
    );

    if (missingFields.length > 0) {
      return res.status(400).json({
        message: "Required fields are missing",
        errors: missingFields.map((field) => ({
          field,
          message: requiredFields[field],
        })),
      });
    }

    // Validate company ID format
    if (!mongoose.Types.ObjectId.isValid(companyId)) {
      return res.status(400).json({
        message: "Invalid company ID format",
        errors: [{ field: "companyId", message: "Must be a valid MongoDB ObjectId" }],
      });
    }

    // Validate description length (schema max: 250)
    if (description.length > 250) {
      return res.status(400).json({
        message: "Description too long",
        errors: [
          {
            field: "description",
            message: "Job description must not exceed 250 characters",
          },
        ],
      });
    }

    // Validate experience range
    if (
      min_experience !== undefined &&
      (min_experience < 0 || (max_experience !== undefined && max_experience < min_experience))
    ) {
      return res.status(400).json({
        message: "Invalid experience range",
        errors: [
          {
            field: "experience",
            message:
              "Minimum experience must be non-negative and less than or equal to maximum experience",
          },
        ],
      });
    }

    // Validate salary range
    if (
      min_salary !== undefined &&
      (min_salary < 0 || (max_salary !== undefined && max_salary < min_salary))
    ) {
      return res.status(400).json({
        message: "Invalid salary range",
        errors: [
          {
            field: "salary",
            message: "Minimum salary must be non-negative and less than or equal to maximum salary",
          },
        ],
      });
    }

    // Validate URL format for applylink
    if (!isHttpsUrl(applylink)) {
      return res.status(400).json({
        message: "Invalid application link",
        errors: [
          {
            field: "applylink",
            message: "Must be a valid URL",
          },
        ],
      });
    }

    // Validate last_date
    const deadline = new Date(last_date);
    if (isNaN(deadline.getTime())) {
      return res.status(400).json({
        message: "Invalid deadline format",
        errors: [
          {
            field: "last_date",
            message: "Deadline must be a valid date",
          },
        ],
      });
    }

    if (deadline < new Date()) {
      return res.status(400).json({
        message: "Invalid deadline",
        errors: [
          {
            field: "last_date",
            message: "Deadline must be a future date",
          },
        ],
      });
    }

    // Validate arrays
    const validatedCities = Array.isArray(cities) ? cities : cities ? [cities] : [];
    if (validatedCities.some((city) => typeof city !== "string" || !city.trim())) {
      return res.status(400).json({
        message: "Invalid cities format",
        errors: [
          {
            field: "cities",
            message: "Cities must be an array of non-empty strings",
          },
        ],
      });
    }

    const validatedSkills = Array.isArray(skills_required) ? skills_required : skills_required ? [skills_required] : [];
    if (validatedSkills.some((skill) => typeof skill !== "string" || !skill.trim())) {
      return res.status(400).json({
        message: "Invalid skills format",
        errors: [
          {
            field: "skills_required",
            message: "Skills must be an array of non-empty strings",
          },
        ],
      });
    }

    // Validate currency (optional, defaults to INR)
    const validCurrencies = ["INR", "USD", "EUR", "GBP", "AUD"]; // Example list
    if (currency && !validCurrencies.includes(currency)) {
      return res.status(400).json({
        message: "Invalid currency",
        errors: [
          {
            field: "currency",
            message: `Currency must be one of: ${validCurrencies.join(", ")}`,
          },
        ],
      });
    }

      // ✅ Add userId from req.user
      const userId = req.user.id;

    // Create new job
    const newJob = new Job({
      role: role.trim(),
      min_experience: min_experience || 0,
      max_experience,
      country: country.trim(),
      cities: validatedCities.map((city) => city.trim()),
      remote: Boolean(remote),
      skills_required: validatedSkills.map((skill) => skill.trim()),
      companyId,
      min_salary,
      max_salary,
      currency: currency || "INR",
      applylink: applylink.trim(),
      last_date: deadline,
      description: description.trim(),
      verified: false,
      userId, // ✅ This line adds the user ID from JWT
    });

    const savedJob = await newJob.save();

    res.status(201).json({
      message: "Job created successfully",
      job: savedJob,
    });
  } catch (err) {
    console.error("Error creating job:", err);

    // Handle Mongoose validation errors
    if (err.name === "ValidationError") {
      return res.status(400).json({
        message: "Validation failed",
        errors: Object.values(err.errors).map((e) => ({
          field: e.path,
          message: e.message,
        })),
      });
    }

    // Handle MongoDB duplicate key errors
    if (err.name === "MongoServerError" && err.code === 11000) {
      const field = Object.keys(err.keyValue)[0];
      return res.status(400).json({
        message: "Duplicate job entry",
        errors: [
          {
            field,
            message: `A job with this ${field} already exists`,
          },
        ],
      });
    }

    // Handle connection or timeout errors
    if (err.name === "MongooseError" || err.name === "MongoNetworkError") {
      return res.status(503).json({
        message: "Database connection error",
        errors: [
          {
            message: "Unable to connect to the database. Please try again later.",
          },
        ],
      });
    }

    // Generic error handling
    res.status(500).json({
      message: "An unexpected error occurred while creating the job",
      errors: [{ message: err.message }],
    });
  }
};

// Update job by ID (for admin or job owner)
exports.updateJob = async (req, res) => {
  try {
    const jobId = req.params.id

    // Validate ObjectId
    if (!mongoose.Types.ObjectId.isValid(jobId)) {
      return res.status(400).json({ message: "Invalid job ID format" })
    }

    const filter = { _id: jobId, userId: req.user.id }
    const editableFields = [
      "role", "min_experience", "max_experience", "country", "cities", "remote",
      "skills_required", "companyId", "min_salary", "max_salary", "currency",
      "applylink", "last_date", "description",
    ]
    const updateData = Object.fromEntries(
      editableFields.filter(field => Object.hasOwn(req.body, field)).map(field => [field, req.body[field]])
    )
    if (!Object.keys(updateData).length) {
      return res.status(400).json({ message: "No editable job fields supplied" })
    }

    if (Object.hasOwn(updateData, "applylink") && !isHttpsUrl(updateData.applylink)) {
      return res.status(400).json({ message: "Application link must be a valid HTTPS URL" })
    }

    // Handle arrays properly
    if (updateData.cities && !Array.isArray(updateData.cities)) {
      updateData.cities = updateData.cities ? [updateData.cities] : []
    }

    if (updateData.skills_required && !Array.isArray(updateData.skills_required)) {
      updateData.skills_required = updateData.skills_required ? [updateData.skills_required] : []
    }

    // Update the job
    const options = { new: true, runValidators: true }
    let updatedJob = await Job.findOneAndUpdate(filter, { $set: { ...updateData, verified: false } }, options)
    if (!updatedJob && await User.exists({ _id: req.user.id, admin: true })) {
      updatedJob = await Job.findByIdAndUpdate(jobId, { $set: updateData }, options)
    }
    if (!updatedJob) {
      return res.status(404).json({ message: "Job not found" })
    }

    res.json({
      message: "Job updated successfully",
      job: updatedJob,
    })
  } catch (err) {
    console.error("Error updating job:", err)

    if (err.name === "ValidationError") {
      return res.status(400).json({
        message: "Validation error",
        errors: Object.values(err.errors).map((e) => e.message),
      })
    }

    res.status(500).json({ message: "Server error" })
  }
}


exports.getJobsForVerification = async (req, res) => {
  try {
    const unverifiedJobs = await Job.aggregate([
      // Match only unverified jobs
      { $match: { verified: false } },

      // Lookup to get company details
      {
        $lookup: {
          from: "companies",
          localField: "companyId",
          foreignField: "_id",
          as: "companyDetails",
        },
      },
      { $unwind: "$companyDetails" },

      // Lookup to get user details
      {
        $lookup: {
          from: "users",
          localField: "userId",
          foreignField: "_id",
          as: "userDetails",
        },
      },
      { $unwind: "$userDetails" },

      // Project fields with company and user info
      {
        $project: {
          _id: 1,
          role: 1,
          min_experience: 1,
          max_experience: 1,
          country: 1,
          cities: 1,
          remote: 1,
          skills_required: 1,
          min_salary: 1,
          max_salary: 1,
          currency: 1,
          applylink: 1,
          last_date: 1,
          description: 1,
          verified: 1,
          createdAt: 1,
          updatedAt: 1,
          company: {
            _id: "$companyDetails._id",
            name: "$companyDetails.name",
          },
          user: {
            _id: "$userDetails._id",
            firstName: "$userDetails.firstName",
            lastName: "$userDetails.lastName",
            email: "$userDetails.email",
            username: "$userDetails.username",
          },
        },
      },

      // Sort by creation date (newest first)
      { $sort: { createdAt: -1 } },
    ]);

    res.json({
      count: unverifiedJobs.length,
      jobs: unverifiedJobs,
    });
  } catch (err) {
    console.error("Error fetching jobs for verification:", err);
    res.status(500).json({ message: "Server error" });
  }
};


// Delete job by ID (admin only)
exports.deleteJob = async (req, res) => {
  try {
    const jobId = req.params.id

    // Validate ObjectId
    if (!mongoose.Types.ObjectId.isValid(jobId)) {
      return res.status(400).json({ message: "Invalid job ID format" })
    }

    const job = await Job.findById(jobId)

    if (!job) {
      return res.status(404).json({ message: "Job not found" })
    }

    // Delete the job
    await Job.findByIdAndDelete(jobId)

    res.json({
      message: "Job deleted successfully",
      jobId,
    })
  } catch (err) {
    console.error("Error deleting job:", err)
    res.status(500).json({ message: "Server error" })
  }
}

exports.verifyJob = async (req, res) => {
  try {
    const jobId = req.params.id;

    // Validate ObjectId
    if (!mongoose.Types.ObjectId.isValid(jobId)) {
      return res.status(400).json({ message: 'Invalid job ID format' });
    }

    const job = await Job.findById(jobId);

    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }


    job.verified = true;
    await job.save();

    res.json({
      message: 'Job verified successfully',
      job,
    });
  } catch (err) {
    console.error('Error verifying job:', err);
    res.status(500).json({ message: 'Server error' });
  }
};
