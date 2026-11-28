async function getListingPage(model, matchingStages, pageStages, limit) {
  // Keep large API pages on separate queries to avoid MongoDB's facet document size limit.
  if (limit > 100) {
    const [items, counts] = await Promise.all([
      model.aggregate([...matchingStages, ...pageStages]).exec(),
      model.aggregate([...matchingStages, { $count: 'total' }]).exec(),
    ]);
    return { items, total: counts[0]?.total ?? 0 };
  }

  const [{ items, counts }] = await model.aggregate([
    ...matchingStages,
    { $facet: { items: pageStages, counts: [{ $count: 'total' }] } },
  ]).exec();
  return { items, total: counts[0]?.total ?? 0 };
}

module.exports = getListingPage;
