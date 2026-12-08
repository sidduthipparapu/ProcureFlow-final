export function requestSummary(requests) {
  const result={total:requests.length,pending:0,approved:0,rejected:0,awaitingReview:0};
  for(const request of requests){
    if(['pending','approved','rejected'].includes(request.status))result[request.status]++;
    if(request.canDecide)result.awaitingReview++;
  }
  return result;
}
