// Local-only client for the private Core export authority fixture.
// The service binding itself is the trust boundary; never route this URL publicly.
export function privateExportReader(service, ownerBearer, page) {
  return {
    async authorize(job, bearer=ownerBearer) {
      const response=await service.fetch(new Request(`https://core.internal/internal/export/status/${job.id}`,{headers:{authorization:bearer}}));
      if (!response.ok) throw Error('denied');
      const result=await response.json();
      if (result.id!==job.id) throw Error('denied');
    },
    page,
  };
}
