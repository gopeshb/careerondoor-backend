async function getListingPage(model, { listingFilters, keywordFilters, keyword, pageStages }) {
  const matchingStages = [
    { $match: listingFilters },
    {
      $lookup: {
        from: 'companies',
        localField: 'companyId',
        foreignField: '_id',
        as: 'companyDetails',
        pipeline: [{
          $project: { name: 1, workEnv: 1, jobSec: 1, salary: 1, avgRating: 1, TotalReviews: 1 },
        }],
      },
    },
    { $unwind: '$companyDetails' },
  ];

  if (keywordFilters) {
    matchingStages.push({
      $match: { $or: [
        ...keywordFilters,
        { 'companyDetails.name': { $regex: keyword, $options: 'i' } },
      ] },
    });
  }

  const [{ items, counts }] = await model.aggregate([
    ...matchingStages,
    { $facet: { items: pageStages, counts: [{ $count: 'total' }] } },
  ]).exec();
  return { items, total: counts[0]?.total ?? 0 };
}

module.exports = getListingPage;
