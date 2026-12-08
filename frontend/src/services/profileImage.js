export async function prepareAvatar(file){
  if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Choose a JPG, PNG or WebP image.');
  if(file.size>10*1024*1024)throw new Error('Choose an image smaller than 10 MB.');
  const url=URL.createObjectURL(file);
  try{
    const img=new Image();img.src=url;
    await img.decode();
    if(!img.naturalWidth||!img.naturalHeight)throw new Error('Image could not be opened.');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=320;
    const context=canvas.getContext('2d');if(!context)throw new Error('Image processing is unavailable.');
    const side=Math.min(img.naturalWidth,img.naturalHeight);
    context.fillStyle='#ffffff';context.fillRect(0,0,320,320);
    context.drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,320,320);
    for(const quality of [.86,.72,.55,.4]){
      const result=canvas.toDataURL('image/jpeg',quality);
      if(result.startsWith('data:image/jpeg;base64,')&&result.length<200*1024)return result;
    }
    throw new Error('Image is too large after resizing. Try another photo.');
  }finally{URL.revokeObjectURL(url);}
}
